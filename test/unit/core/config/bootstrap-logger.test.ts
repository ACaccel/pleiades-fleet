import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createBootstrapLogger,
  fileLogsEnabled,
} from '../../../../src/core/config/bootstrap-logger';
import { flushFileSinks } from '../../../../src/core/logger';

let rootDir: string;

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'bootstrap-logger-'));
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('LOG_DIR', rootDir);
  vi.stubEnv('LOG_LEVEL', undefined);
  vi.stubEnv('LOG_RETENTION_DAYS', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(rootDir, { recursive: true, force: true });
});

/** Every record the bot's file sink has written to its bot-level log files. */
const written = (botId: string): Record<string, unknown>[] => {
  const dir = join(rootDir, botId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.log'))
    .flatMap((name) =>
      readFileSync(join(dir, name), 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
};

const dayKey = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => (index === 0 ? String(part) : String(part).padStart(2, '0')))
    .join('-');

describe('createBootstrapLogger', () => {
  it('with fileRouter:false yields a console-only logger that needs no `bot` binding', () => {
    // Regression for the `npm run register` crash: the file-router sink throws
    // on any record missing a `bot` binding. The register CLI has none, so
    // it must opt out of the file router. With fileRouter:false the sink
    // is never attached, so logging a `bot`-less record is safe.
    const logger = createBootstrapLogger({ component: 'register' }, { fileRouter: false });
    expect(typeof logger.info).toBe('function');
    expect(() => logger.info({ component: 'register' }, 'no bot binding here')).not.toThrow();
    expect(readdirSync(rootDir)).toEqual([]);
  });

  it('writes records of the bot to its file at the default info level', async () => {
    const logger = createBootstrapLogger({ bot: 'nijika' });
    logger.debug('below the default level');
    logger.info('kept');
    await flushFileSinks(2000);
    expect(written('nijika').map((record) => record.msg)).toEqual(['kept']);
    expect(written('nijika')[0]).toMatchObject({ level: 30 });
  });

  it('falls back to info for an unknown LOG_LEVEL and honours a valid one', async () => {
    vi.stubEnv('LOG_LEVEL', 'loud');
    const fallback = createBootstrapLogger({ bot: 'tomori' });
    fallback.debug('dropped');
    fallback.info('kept');
    await flushFileSinks(2000);
    expect(written('tomori').map((record) => record.msg)).toEqual(['kept']);

    vi.stubEnv('LOG_LEVEL', 'debug');
    const verbose = createBootstrapLogger({ bot: 'konata' });
    verbose.debug('now kept');
    await flushFileSinks(2000);
    expect(written('konata').map((record) => record.msg)).toEqual(['now kept']);
  });

  it('writes nothing when the level is silent or LOG_DIR is empty', async () => {
    vi.stubEnv('LOG_LEVEL', 'silent');
    createBootstrapLogger({ bot: 'nijika' }).fatal('muted');
    vi.stubEnv('LOG_LEVEL', 'info');
    vi.stubEnv('LOG_DIR', '');
    createBootstrapLogger({ bot: 'nijika' }).info('console only');
    await flushFileSinks(2000);
    expect(readdirSync(rootDir)).toEqual([]);
  });

  it('builds a console logger in development when NODE_ENV is unset', () => {
    vi.stubEnv('NODE_ENV', undefined);
    vi.stubEnv('LOG_LEVEL', 'silent');
    const logger = createBootstrapLogger({ bot: 'nijika' });
    logger.info('muted');
    expect(readdirSync(rootDir)).toEqual([]);
  });

  it('refuses a file sink without a bot id in the base bindings', () => {
    expect(() => createBootstrapLogger()).toThrow(/botId/);
    expect(() => createBootstrapLogger({ bot: 42 })).toThrow(/botId/);
  });

  it('prunes old logs by LOG_RETENTION_DAYS and never lets an invalid value disable retention', async () => {
    const seed = (botId: string, ageDays: number): string => {
      const old = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
      mkdirSync(join(rootDir, botId), { recursive: true });
      const file = join(rootDir, botId, `${dayKey(old)}.log`);
      writeFileSync(file, 'x');
      return file;
    };
    const gone = (file: string): Promise<void> =>
      vi.waitFor(() => {
        expect(existsSync(file)).toBe(false);
      });

    vi.stubEnv('LOG_RETENTION_DAYS', '5');
    const tenDaysOld = seed('strict', 10);
    createBootstrapLogger({ bot: 'strict' });
    await gone(tenDaysOld);

    // An unparsable value would read as 0 (retention off); the default of 90 days applies.
    vi.stubEnv('LOG_RETENTION_DAYS', 'five');
    const invalid = seed('invalid', 100);
    createBootstrapLogger({ bot: 'invalid' });
    await gone(invalid);

    vi.stubEnv('LOG_RETENTION_DAYS', undefined);
    const unset = seed('unset', 100);
    createBootstrapLogger({ bot: 'unset' });
    await gone(unset);
  });
});

describe('fileLogsEnabled', () => {
  it('is on for the default or a named log directory', () => {
    expect(fileLogsEnabled({})).toBe(true);
    expect(fileLogsEnabled({ LOG_DIR: '/var/log/bots', LOG_LEVEL: 'warn' })).toBe(true);
  });

  it('is off for a blank directory or the silent level', () => {
    expect(fileLogsEnabled({ LOG_DIR: '' })).toBe(false);
    expect(fileLogsEnabled({ LOG_LEVEL: 'silent' })).toBe(false);
  });
});
