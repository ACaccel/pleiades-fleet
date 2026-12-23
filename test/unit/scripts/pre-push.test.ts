import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const checks = [
  'typecheck',
  'build:check',
  'lint',
  'format:check',
  'docs:check',
  'handlers:gen:check',
  'config:docs:check',
  'knip',
  'knip:prod',
  'security',
  'test:coverage',
];

let gates: {
  PARALLEL_GATES: string[];
  SERIAL_GATES: string[];
  VITEST_PROJECTS: string[];
  emptyProjects: (counts: Record<string, number>, projects?: string[]) => string[];
};
beforeAll(async () => {
  gates = (await import(pathToFileURL(resolve('scripts/run-gates.mjs')).href)) as typeof gates;
});

describe('quality gate list', () => {
  it('is one list shared by npm run verify and the pre-push hook', () => {
    const hook = readFileSync(resolve('.githooks/pre-push'), 'utf8');
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.verify).toBe('node scripts/run-gates.mjs');
    expect(hook).toMatch(/node "\$gates"/);
    expect([...gates.PARALLEL_GATES, ...gates.SERIAL_GATES]).toEqual(checks);
    expect(gates.SERIAL_GATES).toEqual(['test:coverage']);
    for (const gate of checks) expect(pkg.scripts[gate]).toBeDefined();
  });
});

describe('empty Vitest project check', () => {
  it('names every project without a collected test, including absent ones', () => {
    expect(gates.emptyProjects({ unit: 3, i18n: 0 }, ['unit', 'i18n', 'tools'])).toEqual([
      'i18n',
      'tools',
    ]);
    expect(gates.emptyProjects({ unit: 1, tools: 2 }, ['unit', 'tools'])).toEqual([]);
  });
});

describe('pre-push hook', () => {
  let root: string;
  let repo: string;
  let bin: string;
  let log: string;
  let scans: string;
  let childRepo: string;
  let head: string;
  let localVariables: string[];
  let env: NodeJS.ProcessEnv;
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pleiades-pre-push-'));
    repo = join(root, 'repository');
    bin = join(root, 'bin');
    log = join(root, 'checks.jsonl');
    scans = join(root, 'scans.jsonl');
    childRepo = join(root, 'gate-repository');
    mkdirSync(repo);
    mkdirSync(bin);
    localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    env = { ...process.env };
    for (const name of localVariables) delete env[name];
    git('init', '--quiet');
    writeFileSync(join(repo, 'sentinel.txt'), 'original repository\n');
    git('add', 'sentinel.txt');
    git(
      '-c',
      'user.name=Test User',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--quiet',
      '-m',
      'test: initialize repository',
    );
    head = git('rev-parse', 'HEAD');
    writeFileSync(
      join(bin, 'npm'),
      `#!${process.execPath}\n` +
        String.raw`const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
for (const name of JSON.parse(process.env.TEST_GIT_LOCAL_VARIABLES)) {
  if (Object.hasOwn(process.env, name)) throw new Error('Inherited Git variable: ' + name);
}
appendFileSync(process.env.TEST_GATE_LOG, JSON.stringify(process.argv.slice(2)) + '\n');
if (process.argv[3] === process.env.TEST_FAIL_GATE) {
  console.error('fixture failure in ' + process.argv[3]);
  process.exit(1);
}
const countsArgument = process.argv.find((arg) => arg.startsWith('--outputFile.project-counts='));
if (countsArgument !== undefined) {
  const counts = Object.fromEntries(
    JSON.parse(process.env.TEST_VITEST_PROJECTS).map((name) => [
      name,
      name === process.env.TEST_EMPTY_PROJECT ? 0 : 1,
    ]),
  );
  writeFileSync(countsArgument.split('=')[1], JSON.stringify(counts));
}
if (process.argv[3] === 'test:coverage') {
  const cwd = process.env.TEST_CHILD_REPO;
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '--quiet');
  writeFileSync(join(cwd, 'child.txt'), 'independent repository\n');
  git('add', 'child.txt');
  git('-c', 'user.name=Test User', '-c', 'user.email=test@example.invalid',
      '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'test: child repository');
}
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, 'gitleaks'),
      `#!${process.execPath}\n` +
        String.raw`require('node:fs').appendFileSync(process.env.TEST_SCAN_LOG, JSON.stringify(process.argv.slice(2)) + '\n');
process.exit(Number(process.env.TEST_GITLEAKS_EXIT ?? 0));
`,
      { mode: 0o755 },
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const push = (
    extra: NodeJS.ProcessEnv = {},
    input = `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`,
  ) =>
    spawnSync('sh', [resolve('.githooks/pre-push')], {
      cwd: repo,
      encoding: 'utf8',
      input,
      env: {
        ...env,
        PATH: `${bin}:${env.PATH ?? ''}`,
        GIT_DIR: join(repo, '.git'),
        GIT_COMMON_DIR: join(repo, '.git'),
        GIT_WORK_TREE: repo,
        GIT_INDEX_FILE: join(repo, '.git/index'),
        GIT_PREFIX: '',
        TEST_GIT_LOCAL_VARIABLES: JSON.stringify(localVariables),
        TEST_GATE_LOG: log,
        TEST_SCAN_LOG: scans,
        TEST_CHILD_REPO: childRepo,
        TEST_VITEST_PROJECTS: JSON.stringify(gates.VITEST_PROJECTS),
        ...extra,
      },
    });
  const gateLog = (): string[][] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[])
      : [];

  it('scans the pushed commits, then runs the static gates in parallel and the tests last', () => {
    const originalConfig = readFileSync(join(repo, '.git/config'), 'utf8');
    const result = push();
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(readFileSync(scans, 'utf8').trim()).toBe(
      JSON.stringify([
        'git',
        '--no-banner',
        '--redact',
        '--verbose',
        `--log-opts=${head} --not --remotes`,
        '.',
      ]),
    );
    const ran = gateLog();
    expect(
      ran
        .slice(0, -1)
        .map(([, gate]) => gate)
        .sort(),
    ).toEqual([...gates.PARALLEL_GATES].sort());
    const [run, coverage, separator, ...coverageArguments] = ran.at(-1) ?? [];
    expect([run, coverage, separator]).toEqual(['run', 'test:coverage', '--']);
    expect(coverageArguments).toEqual([
      '--reporter=default',
      '--reporter=./scripts/vitest-project-counts.ts',
      expect.stringMatching(/^--outputFile\.project-counts=.+project-counts\.json$/),
    ]);
    expect(result.stdout).toContain(
      `All ${gates.VITEST_PROJECTS.length} Vitest projects contain tests.`,
    );
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('status', '--porcelain')).toBe('');
    expect(readFileSync(join(repo, '.git/config'), 'utf8')).toBe(originalConfig);
    expect(readFileSync(join(repo, 'sentinel.txt'), 'utf8')).toBe('original repository\n');
    expect(
      execFileSync('git', ['log', '-1', '--format=%s'], {
        cwd: childRepo,
        env,
        encoding: 'utf8',
      }).trim(),
    ).toBe('test: child repository');
  });

  it('stops before the gates when the secret scan finds a leak', () => {
    const result = push({ TEST_GITLEAKS_EXIT: '1' });
    expect(result.status).toBe(1);
    expect(gateLog()).toEqual([]);
  });

  it('refuses the push with install instructions when gitleaks is not installed', () => {
    rmSync(join(bin, 'gitleaks'));
    const result = push({ PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('gitleaks is required');
    expect(result.stderr).toContain('https://github.com/gitleaks/gitleaks#installing');
    expect(existsSync(scans)).toBe(false);
    expect(gateLog()).toEqual([]);
  });

  it('needs no scanner for a push that only deletes a branch', () => {
    rmSync(join(bin, 'gitleaks'));
    const zero = '0'.repeat(40);
    const result = push(
      { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` },
      `(delete) ${zero} refs/heads/feature ${head}\n`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(gateLog()).toEqual([]);
  });

  it('fails the coverage gate when a Vitest project collected no tests', () => {
    const result = push({ TEST_EMPTY_PROJECT: 'tools' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Empty Vitest projects: tools');
    expect(result.stderr).toContain('Gates failed: test:coverage');
  });

  it('fails on a failed gate, prints its output and skips the tests', () => {
    const result = push({ TEST_FAIL_GATE: 'lint' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAIL lint');
    expect(result.stdout).toContain('fixture failure in lint');
    expect(result.stderr).toContain('Gates failed: lint');
    expect(gateLog().map(([, gate]) => gate)).not.toContain('test:coverage');
  });
});
