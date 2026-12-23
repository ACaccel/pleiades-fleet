import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  .trim()
  .split('\n');
/** The test environment minus Git's repository variables, which a hook run would inherit. */
const cleanEnvironment = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const name of localVariables) delete env[name];
  return env;
};
const realGitleaks =
  spawnSync('sh', ['-c', 'command -v gitleaks'], { encoding: 'utf8' }).stdout.trim() || undefined;

describe('pre-commit hook', () => {
  let root: string;
  let repo: string;
  let bin: string;
  let log: string;
  let env: NodeJS.ProcessEnv;
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pleiades-pre-commit-'));
    repo = join(root, 'repository');
    bin = join(root, 'bin');
    log = join(root, 'calls.log');
    mkdirSync(repo);
    mkdirSync(bin);
    env = cleanEnvironment();
    git('init', '--quiet');
    writeFileSync(join(repo, 'notes.txt'), 'staged content\n');
    git('add', 'notes.txt');
    // Stand-ins for the project runtime (Prettier, the owner-doc check) and gitleaks.
    writeFileSync(join(bin, 'node'), '#!/bin/sh\necho "node $*" >>"$TEST_CALL_LOG"\n', {
      mode: 0o755,
    });
    writeFileSync(
      join(bin, 'gitleaks'),
      '#!/bin/sh\necho "gitleaks $*" >>"$TEST_CALL_LOG"\nexit "${TEST_GITLEAKS_EXIT:-0}"\n',
      { mode: 0o755 },
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const commit = (extra: NodeJS.ProcessEnv = {}) =>
    spawnSync('sh', [resolve('.githooks/pre-commit')], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...env, PATH: `${bin}:${env.PATH ?? ''}`, TEST_CALL_LOG: log, ...extra },
    });
  const calls = (): string[] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];

  it('scans the staged changes for secrets before the format check', () => {
    const result = commit();
    expect(result.status, result.stderr).toBe(0);
    const ran = calls();
    expect(ran[0]).toBe('gitleaks git --staged --no-banner --redact --verbose .');
    expect(ran[1]).toBe(
      'node scripts/runtime.mjs exec prettier --check --ignore-unknown notes.txt',
    );
    expect(ran[2]).toBe('node scripts/check-docs.mjs --owners-staged');
  });

  it('refuses the commit when the scan finds a secret', () => {
    const result = commit({ TEST_GITLEAKS_EXIT: '1' });
    expect(result.status).toBe(1);
    expect(calls()).toEqual(['gitleaks git --staged --no-banner --redact --verbose .']);
  });

  it('refuses the commit with install instructions when gitleaks is not installed', () => {
    rmSync(join(bin, 'gitleaks'));
    const result = commit({ PATH: `${bin}:/usr/bin:/bin` });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('gitleaks is required');
    expect(result.stderr).toContain('https://github.com/gitleaks/gitleaks#installing');
    expect(calls()).toEqual([]);
  });

  // The real scanner takes a few seconds on a loaded machine.
  it.skipIf(realGitleaks === undefined)(
    'blocks a staged credential with the real scanner',
    { timeout: 30_000 },
    () => {
      rmSync(join(bin, 'gitleaks'));
      // Assembled at run time so this file itself holds no credential-shaped literal.
      const uri = ['mongodb', '://', 'operator', ':', 'Zq8vN3xLw', '@', 'db.example.invalid/'].join(
        '',
      );
      writeFileSync(join(repo, 'leak.ts'), `export const uri = '${uri}';\n`);
      writeFileSync(join(repo, '.gitleaks.toml'), readFileSync(resolve('.gitleaks.toml')));
      git('add', 'leak.ts', '.gitleaks.toml');
      const result = commit({ PATH: `${bin}:${dirname(realGitleaks ?? '')}:/usr/bin:/bin` });
      expect(result.status).toBe(1);
      expect(`${result.stdout}${result.stderr}`).toContain('mongodb-connection-uri');
      expect(`${result.stdout}${result.stderr}`).not.toContain('Zq8vN3xLw');
      expect(calls()).toEqual([]);
    },
  );
});
