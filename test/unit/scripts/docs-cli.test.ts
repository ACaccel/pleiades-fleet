import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const checkDocs = resolve('scripts/check-docs.mjs');
const driftCheck = resolve('scripts/drift-check.mjs');

let repo: string;

function git(...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd: repo, encoding: 'utf8', env: cleanEnv() },
  ).trim();
}

/** Drops hook-inherited Git variables so the fixture repository stays isolated. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];
  return env;
}

function write(rel: string, content: string): void {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), content);
}

function run(script: string, ...args: string[]) {
  return spawnSync(process.execPath, [script, '--root', repo, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: cleanEnv(),
  });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'pleiades-docs-cli-'));
  git('init', '--quiet');
  write('README.md', '# R\n[a](docs/a.md)\n');
  write('docs/a.md', '# A\n');
  write(
    'docs/budgets.json',
    JSON.stringify({ files: { 'README.md': { max: 5 }, 'docs/a.md': { max: 5 } } }),
  );
  write(
    'scripts/doc-owners.json',
    JSON.stringify({ owners: [{ paths: ['src/**'], docs: ['README.md'] }] }),
  );
  write('src/x.ts', 'export {};\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('docs:check CLI', () => {
  it('lists tracked and untracked Markdown files and exits 0 when clean', () => {
    git('add', '.');
    write('docs/new.md', '# New\n');
    const result = run(checkDocs);
    expect(result.stdout).toContain('docs:check ok: 3 Markdown files.');
    expect(result.status).toBe(0);
  });

  it('prints file:line problems and exits 1', () => {
    write('docs/new.md', '# New\n[x](gone.md)\n');
    const result = run(checkDocs);
    expect(result.stdout).toContain('docs/new.md:2: broken link: gone.md');
    expect(result.status).toBe(1);
  });

  it('treats a gitignored path token as existing', () => {
    write('.gitignore', 'src/secret.json\n');
    write('docs/new.md', '`src/secret.json` and `src/missing.json`\n');
    const result = run(checkDocs);
    expect(result.stdout).toContain('path does not exist: src/missing.json');
    expect(result.stdout).not.toContain('src/secret.json');
  });

  it('rejects unknown arguments', () => {
    expect(run(checkDocs, '--nope').status).not.toBe(0);
  });
});

describe('docs:check --owners-staged', () => {
  it('warns without failing when staged code lacks its owner doc', () => {
    git('add', '.');
    git('commit', '--quiet', '-m', 'test: seed');
    write('src/x.ts', 'export const x = 1;\n');
    git('add', 'src/x.ts');
    const result = run(checkDocs, '--owners-staged');
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('warning: src/x.ts changed without an owner doc');
    expect(result.stderr).toContain('README.md');
  });

  it('stays quiet when the owner doc is staged too', () => {
    git('add', '.');
    git('commit', '--quiet', '-m', 'test: seed');
    write('src/x.ts', 'export const x = 1;\n');
    write('README.md', '# R\n[a](docs/a.md)\nmore\n');
    git('add', 'src/x.ts', 'README.md');
    const result = run(checkDocs, '--owners-staged');
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});

describe('docs:drift CLI', () => {
  it('reports budget headroom, owner drift and a missing tag without failing', () => {
    git('add', '.');
    git('commit', '--quiet', '-m', 'test: seed');
    write('src/x.ts', 'export const x = 1;\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'feat: change code');
    const result = run(driftCheck);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('README.md 2/5');
    expect(result.stdout).toMatch(/README\.md: 1 commit\(s\) touched src\/\*\*/);
    expect(result.stdout).toContain('feat: change code');
    expect(result.stdout).toContain('no release tag reachable');
  });

  it('lists upgrade notes that were added before the latest tag', () => {
    write('docs/upgrading.md', '# Upgrading\n## Old note\ntext\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'docs: add note');
    git('tag', 'v1.0.0');
    write('docs/upgrading.md', '# Upgrading\n## Old note\ntext\n## New note\ntext\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'docs: add new note');
    const result = run(driftCheck);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('"Old note" was added in');
    expect(result.stdout).not.toContain('New note');
  });

  it('exits 1 when docs:check reports problems', () => {
    write('docs/new.md', '[x](gone.md)\n');
    const result = run(driftCheck);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('broken link: gone.md');
  });
});
