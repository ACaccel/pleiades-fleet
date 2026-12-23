/**
 * CI and the local gates must not drift apart.
 *
 * `scripts/run-gates.mjs` owns the gate list behind `npm run verify` and
 * the pre-push hook; `.github/workflows/ci.yml` spells its steps out one
 * by one so each gate gets its own log. These checks fail when a gate is
 * added locally but not in CI, when the empty-project check covers a
 * different set of Vitest projects in either place, and when a workflow
 * uses an action by a moving tag instead of a pinned commit.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { projects } from '../../../vitest.projects';

const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const CI_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');

interface Gates {
  PARALLEL_GATES: readonly string[];
  SERIAL_GATES: readonly string[];
  VITEST_PROJECTS: readonly string[];
}

let gates: Gates;
beforeAll(async () => {
  gates = (await import(pathToFileURL(join(REPO_ROOT, 'scripts', 'run-gates.mjs')).href)) as Gates;
});

/** Every `npm run <script>` the workflow invokes, comments excluded. */
export const npmScriptsRun = (workflow: string): ReadonlySet<string> => {
  const scripts = new Set<string>();
  for (const line of workflow.split('\n')) {
    const code = line.replace(/(^|\s)#.*$/, '$1');
    for (const match of code.matchAll(/\bnpm run ([\w:.-]+)/g)) scripts.add(match[1] as string);
  }
  return scripts;
};

/** The project names in the CI step that rejects an empty Vitest project. */
export const ciRequiredProjects = (workflow: string): readonly string[] | undefined => {
  const list = /\|\s*\[((?:\s*"[^"]+"\s*,?)+)\]\s*\n\s*\|\s*map\(select/.exec(workflow)?.[1];
  return list?.match(/"[^"]+"/g)?.map((name) => name.slice(1, -1));
};

const yamlFiles = (dir: string): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap((entry) => {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) return yamlFiles(full);
        return /\.ya?ml$/.test(entry) ? [full] : [];
      });

describe('CI runs the local quality gates', () => {
  const workflow = readFileSync(CI_WORKFLOW, 'utf8');

  it('runs every gate of npm run verify', () => {
    const run = npmScriptsRun(workflow);
    const missing = [...gates.PARALLEL_GATES, ...gates.SERIAL_GATES].filter(
      (gate) => !run.has(gate),
    );
    expect(missing, 'Add each scripts/run-gates.mjs gate to .github/workflows/ci.yml').toEqual([]);
  });

  it('records per-project counts in the coverage run', () => {
    expect(workflow).toMatch(
      /npm run test:coverage -- [^\n]*\\\n\s*--reporter=\.\/scripts\/vitest-project-counts\.ts/,
    );
  });

  it('requires tests in the same Vitest projects as the local gate', () => {
    expect(ciRequiredProjects(workflow)).toEqual(gates.VITEST_PROJECTS);
  });

  it('names every configured Vitest project in the local gate', () => {
    const configured = projects.map((project) =>
      typeof project === 'object' && 'test' in project ? project.test?.name : undefined,
    );
    expect([...gates.VITEST_PROJECTS].sort()).toEqual([...configured].sort());
  });
});

describe('GitHub Actions pins', () => {
  it('uses every external action by commit SHA with its release in a comment', () => {
    const unpinned: string[] = [];
    const github = join(REPO_ROOT, '.github');
    for (const file of [
      ...yamlFiles(join(github, 'workflows')),
      ...yamlFiles(join(github, 'actions')),
    ]) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          const uses = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
          if (uses === null || (uses[1] as string).startsWith('./')) return;
          const pinned = /@[0-9a-f]{40}$/.test(uses[1] as string);
          const labelled = /^\s+# v\d+\.\d+\.\d+\s*$/.test(uses[2] as string);
          if (!pinned || !labelled) unpinned.push(`${relative(REPO_ROOT, file)}:${index + 1}`);
        });
    }
    expect(unpinned, 'Pin as `owner/repo@<40-hex sha> # vX.Y.Z`').toEqual([]);
  });
});

describe('the parsers themselves', () => {
  it('collect npm scripts outside comments only', () => {
    expect([
      ...npmScriptsRun(
        '      - run: npm run lint\n      # npm run knip\n  run: |\n    npm run test:coverage -- --x\n',
      ),
    ]).toEqual(['lint', 'test:coverage']);
  });

  it('read the jq project list', () => {
    expect(
      ciRequiredProjects('  | ["unit", "tools"]\n            | map(select(($c[.] // 0) == 0))\n'),
    ).toEqual(['unit', 'tools']);
    expect(ciRequiredProjects('no list here')).toBeUndefined();
  });
});
