import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

type ListBots = (root: string, layout?: string) => string[];

const load = async (): Promise<ListBots> =>
  ((await import(pathToFileURL(resolve('bin/bots.cjs')).href)) as { listBots: ListBots }).listBots;

describe('bot list', () => {
  it('lists every src/bot directory with an entry point, sorted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pleiades-bots-'));
    try {
      for (const [name, entry] of [
        ['zeta', 'index.ts'],
        ['alpha', 'index.ts'],
        ['shared', 'helper.ts'],
      ] as const) {
        mkdirSync(join(root, 'src', 'bot', name), { recursive: true });
        writeFileSync(join(root, 'src', 'bot', name, entry), '');
      }
      writeFileSync(join(root, 'src', 'bot', 'index.ts'), '');
      expect((await load())(root)).toEqual(['alpha', 'zeta']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('lists the compiled entry points of a release', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pleiades-bots-'));
    try {
      for (const [name, entry] of [
        ['zeta', 'index.js'],
        ['alpha', 'index.js'],
        ['source-only', 'index.ts'],
      ] as const) {
        mkdirSync(join(root, 'dist', 'bot', name), { recursive: true });
        writeFileSync(join(root, 'dist', 'bot', name, entry), '');
      }
      expect((await load())(root, 'release')).toEqual(['alpha', 'zeta']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses an unknown layout', async () => {
    const listBots = await load();
    expect(() => listBots(resolve('.'), 'other')).toThrow('unknown bot layout');
  });

  it('finds the five personalities of this repository', async () => {
    expect((await load())(resolve('.'))).toEqual([
      'gopher',
      'konata',
      'msg-archive',
      'nijika',
      'tomori',
    ]);
  });
});
