import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pleiades-env-setup-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(resolve('scripts/setup-env.sh'), join(root, 'scripts/setup-env.sh'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(overrides: NodeJS.ProcessEnv = {}) {
  return spawnSync('bash', [join(root, 'scripts/setup-env.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PLEIADES_FONT_DIR: undefined,
      PLEIADES_NODE_PREFIX: undefined,
      ...overrides,
    },
  });
}

describe('runtime setup safety', () => {
  it('refuses a configured existing Node prefix instead of changing it', () => {
    const result = setup({ PLEIADES_NODE_PREFIX: '/existing/runtime' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unset PLEIADES_NODE_PREFIX');
    expect(existsSync(join(root, '.fonts'))).toBe(false);
  });

  it('refuses a relative font directory before downloading anything', () => {
    const result = setup({ PLEIADES_FONT_DIR: 'fonts' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PLEIADES_FONT_DIR must be an absolute path');
    expect(existsSync(join(root, 'fonts'))).toBe(false);
  });
});
