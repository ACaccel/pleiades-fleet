import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

type ListBots = (root: string) => string[];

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
