import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  .trim()
  .split('\n');

/**
 * Runs the real `scripts/setup-env.sh` against stand-ins for the font, Node
 * and hook installers, so only the hook step at the end is exercised.
 */
describe('setup-env hook installation', () => {
  let root: string;
  let log: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pleiades-setup-hooks-'));
    log = join(root, 'install.log');
    const scripts = join(root, 'scripts');
    const prefixBin = join(root, 'runtime', 'bin');
    mkdirSync(scripts);
    mkdirSync(prefixBin, { recursive: true });
    copyFileSync(resolve('scripts/setup-env.sh'), join(scripts, 'setup-env.sh'));
    writeFileSync(
      join(scripts, 'setup-fonts.mjs'),
      `process.stdout.write(${JSON.stringify(join(root, 'fonts'))} + '\\n');\n`,
    );
    writeFileSync(
      join(scripts, 'setup-node.mjs'),
      `process.stdout.write(${JSON.stringify(join(root, 'runtime'))} + '\\n');\n`,
    );
    writeFileSync(join(prefixBin, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(
      join(scripts, 'install-hooks.sh'),
      '#!/bin/sh\necho installed >>"$TEST_INSTALL_LOG"\nexit "${TEST_INSTALL_EXIT:-0}"\n',
      { mode: 0o755 },
    );
    env = { ...process.env, PLEIADES_FONT_DIR: undefined, PLEIADES_NODE_PREFIX: undefined };
    for (const name of localVariables) delete env[name];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const setup = (extra: NodeJS.ProcessEnv = {}) =>
    spawnSync('bash', [join(root, 'scripts/setup-env.sh')], {
      encoding: 'utf8',
      env: {
        ...env,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        TEST_INSTALL_LOG: log,
        ...extra,
      },
    });
  const gitInit = () => execFileSync('git', ['init', '--quiet'], { cwd: root, env });

  it('installs the hooks in a git checkout and names the missing scanner', () => {
    gitInit();
    const result = setup();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('installed\n');
    expect(result.stderr).toContain('gitleaks is not installed');
  });

  it('keeps a completed setup successful when the installer refuses', () => {
    gitInit();
    const result = setup({ TEST_INSTALL_EXIT: '1' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Git hooks were not installed');
  });

  it('skips the hooks outside a git checkout', () => {
    const result = setup({ GIT_CEILING_DIRECTORIES: dirname(root) });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(log)).toBe(false);
  });
});
