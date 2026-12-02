/**
 * Unit tests for the in-process file-router sink.
 *
 * Records go through a real pino logger, because the sink routes by the
 * metadata pino publishes at write time; the files land under a per-test
 * temp directory.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createFileRouterStream,
  createFixedPathFileStream,
  flushFileSinks,
} from '../../../../src/core/logger/file-router-transport';
import { createLogger, type Logger } from '../../../../src/core/logger/logger';

let rootDir: string;

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'file-router-test-'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(rootDir, { recursive: true, force: true });
});

const dateKey = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/**
 * Redirect `process.stderr.write` for the duration of a case. The sinks
 * report disk failures there rather than through the logger they just
 * failed to serve.
 */
const captureStderr = (): { text: () => string; restore: () => void } => {
  const chunks: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  return {
    text: () => chunks.join(''),
    restore: () => {
      process.stderr.write = original;
    },
  };
};

/** A bot logger writing only to a router sink, as `createBootstrapLogger` wires it. */
const routed = (options: { botId?: string; retentionDays?: number } = {}) => {
  const botId = options.botId ?? 'bot-A';
  const stream = createFileRouterStream({
    rootDir,
    botId,
    ...(options.retentionDays === undefined ? {} : { retentionDays: options.retentionDays }),
  });
  const logger: Logger = createLogger({
    level: 'trace',
    pretty: false,
    base: { bot: botId },
    extraStreams: [{ level: 'trace', stream }],
  });
  const end = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      stream.end((err?: unknown) => {
        if (err !== undefined && err !== null) reject(err as Error);
        else resolve();
      });
    });
  return { stream, logger, end };
};

const readRecords = (file: string): Record<string, unknown>[] =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Whether this process holds `file` open (Linux only). */
const holdsOpen = (file: string): boolean =>
  readdirSync('/proc/self/fd').some((fd) => {
    try {
      return readlinkSync(join('/proc/self/fd', fd)) === file;
    } catch {
      return false;
    }
  });
const linux = existsSync('/proc/self/fd');

describe('file-router stream', () => {
  it('routes a guild-bound record to <root>/<bot>/<guildId>/<date>.log without `bot`', async () => {
    const { logger, end } = routed();
    logger.child({ guildId: '111' }).info({ extra: 1 }, 'hello');
    await end();

    const expected = join(rootDir, 'bot-A', '111', `${dateKey(new Date())}.log`);
    const [record] = readRecords(expected);
    // `bot` is path-encoded only (parent directory `bot-A`); `guildId`
    // stays in-record so downstream aggregators can still key on it.
    expect(record).toMatchObject({ guildId: '111', extra: 1, msg: 'hello', level: 30 });
    expect(record).not.toHaveProperty('bot');
  });

  it('routes by a guildId passed with the log call', async () => {
    const { logger, end } = routed();
    logger.warn({ guildId: '222' }, 'merged');
    await end();
    const [record] = readRecords(join(rootDir, 'bot-A', '222', `${dateKey(new Date())}.log`));
    expect(record).toMatchObject({ guildId: '222', msg: 'merged' });
  });

  it('routes a record without a guild to <root>/<bot>/<date>.log', async () => {
    const { logger, end } = routed();
    logger.info('system line');
    await end();
    const [record] = readRecords(join(rootDir, 'bot-A', `${dateKey(new Date())}.log`));
    expect(record).toMatchObject({ msg: 'system line' });
    expect(record).not.toHaveProperty('bot');
  });

  it('keeps a guildId that is not a directory name in the bot-level file', async () => {
    const { logger, end } = routed();
    logger.child({ guildId: '../escape' }).info('odd');
    await end();
    expect(readRecords(join(rootDir, 'bot-A', `${dateKey(new Date())}.log`))[0]).toMatchObject({
      guildId: '../escape',
    });
    expect(readdirSync(join(rootDir, 'bot-A'))).toEqual([`${dateKey(new Date())}.log`]);
  });

  it('sends a record written without pino metadata to the bot-level file verbatim', async () => {
    const { stream, end } = routed();
    stream.write('{"level":30,"guildId":"333","msg":"raw"}\n');
    await end();
    expect(readRecords(join(rootDir, 'bot-A', `${dateKey(new Date())}.log`))).toEqual([
      { level: 30, guildId: '333', msg: 'raw' },
    ]);
  });

  it('does not parse records to route them', async () => {
    const { logger, end } = routed();
    const child = logger.child({ guildId: '444' });
    const parse = vi.spyOn(JSON, 'parse');
    for (let i = 0; i < 20; i += 1) child.info({ i }, 'busy');
    // The child's bindings are read once and remembered.
    expect(parse.mock.calls.length).toBeLessThanOrEqual(1);
    parse.mockRestore();
    await end();
    expect(readRecords(join(rootDir, 'bot-A', '444', `${dateKey(new Date())}.log`))).toHaveLength(
      20,
    );
  });

  it('creates routed log directories and files for the service user only', async () => {
    const { logger, end } = routed();
    logger.child({ guildId: '555' }).info('x');
    await end();

    const modeOf = (target: string): number => statSync(target).mode & 0o777;
    expect(modeOf(join(rootDir, 'bot-A'))).toBe(0o700);
    expect(modeOf(join(rootDir, 'bot-A', '555'))).toBe(0o700);
    expect(modeOf(join(rootDir, 'bot-A', '555', `${dateKey(new Date())}.log`))).toBe(0o600);
  });

  it('keeps each guild in its own file', async () => {
    const { logger, end } = routed();
    logger.child({ guildId: '1' }).info('a1');
    logger.child({ guildId: '2' }).info('a2');
    await end();
    const today = dateKey(new Date());
    expect(existsSync(join(rootDir, 'bot-A', '1', `${today}.log`))).toBe(true);
    expect(existsSync(join(rootDir, 'bot-A', '2', `${today}.log`))).toBe(true);
  });

  it.runIf(linux)(
    'rotates at the local date change and closes every stream of the past day',
    async () => {
      const day1 = new Date(2026, 4, 25, 23, 59, 30);
      const day2 = new Date(2026, 4, 26, 0, 0, 30);
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(day1);
      const { logger, end } = routed();
      logger.child({ guildId: '1' }).info('before');
      logger.child({ guildId: '2' }).info('idle guild');
      await flushFileSinks(5_000);
      const idle = join(rootDir, 'bot-A', '2', `${dateKey(day1)}.log`);
      expect(holdsOpen(idle)).toBe(true);

      vi.setSystemTime(day2);
      logger.child({ guildId: '1' }).info('after');
      await vi.waitFor(() => expect(holdsOpen(idle)).toBe(false));
      await end();

      const guildDir = join(rootDir, 'bot-A', '1');
      expect(readdirSync(guildDir).sort()).toEqual([
        `${dateKey(day1)}.log`,
        `${dateKey(day2)}.log`,
      ]);
      expect(readFileSync(join(guildDir, `${dateKey(day1)}.log`), 'utf8')).toContain('"before"');
      expect(readFileSync(join(guildDir, `${dateKey(day2)}.log`), 'utf8')).toContain('"after"');
    },
  );

  it.runIf(linux)('closes the past day’s streams at midnight without a new record', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 4, 25, 23, 59, 0));
    const { logger, end } = routed();
    logger.child({ guildId: '7' }).info('last words');
    await flushFileSinks(5_000);
    const file = join(rootDir, 'bot-A', '7', '2026-05-25.log');
    expect(holdsOpen(file)).toBe(true);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await vi.waitFor(() => expect(holdsOpen(file)).toBe(false));
    await end();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an empty rootDir and a botId that is not a directory name', () => {
    expect(() => createFileRouterStream({ rootDir: '', botId: 'bot' })).toThrow(/rootDir/);
    for (const botId of ['', '..', 'a/b']) {
      expect(() => createFileRouterStream({ rootDir, botId })).toThrow(/botId/);
    }
  });

  it('degrades to stderr when the target file cannot be opened', async () => {
    // A file where a directory must go reproduces the disk-level failure
    // class (ENOSPC / EACCES / a removed mount) without needing root:
    // `mkdirSync` rejects it with ENOTDIR.
    writeFileSync(join(rootDir, 'bot-A'), 'not a directory');
    const stderr = captureStderr();
    try {
      // Must not throw: an unopenable log file would otherwise surface as
      // an uncaughtException and the process-level net treats that as fatal.
      const { logger, end } = routed();
      logger.info('hello');
      logger.info('again, within the retry cooldown');
      await expect(end()).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }
    expect(stderr.text().match(/log sink/g)).toHaveLength(1);
  });
});

describe('file-router retention', () => {
  const oldName = '2000-01-01.log';
  const waitGone = async (path: string): Promise<void> => {
    await vi.waitFor(() => {
      expect(existsSync(path)).toBe(false);
    });
  };

  it('prunes expired files at start and clears its timer when the stream ends', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stale = join(rootDir, 'bot1', oldName);
    mkdirSync(join(rootDir, 'bot1'));
    writeFileSync(stale, 'x');

    const sink = createFileRouterStream({ rootDir, botId: 'bot1', retentionDays: 60 });
    await waitGone(stale);
    expect(vi.getTimerCount()).toBe(1);

    await new Promise<void>((resolve) => sink.end(() => resolve()));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears its timers when the stream is destroyed without ending', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const sink = createFileRouterStream({ rootDir, botId: 'bot1', retentionDays: 60 });
    // The retention interval and the midnight sweep.
    expect(vi.getTimerCount()).toBe(2);

    await new Promise<void>((resolve) => {
      sink.once('close', () => resolve());
      sink.destroy();
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does nothing when retention is omitted or 0', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stale = join(rootDir, 'bot1', oldName);
    mkdirSync(join(rootDir, 'bot1'));
    writeFileSync(stale, 'x');

    const plain = createFileRouterStream({ rootDir, botId: 'bot1' });
    const zero = createFileRouterStream({ rootDir, botId: 'bot1', retentionDays: 0 });
    await new Promise<void>((r) => setImmediate(r));

    expect(vi.getTimerCount()).toBe(0);
    expect(existsSync(stale)).toBe(true);
    plain.destroy();
    zero.destroy();
  });
});

describe('fixed-path file stream', () => {
  it('invokes the write callback exactly once per chunk', async () => {
    const filePath = join(rootDir, 'error.log');
    const sink = createFixedPathFileStream(filePath);
    const callbackCounts: number[] = [];

    // A chunk large enough to exceed the default high-water mark takes
    // the backpressure branch, where the previous double/missing
    // callback bug lived.
    for (const chunk of ['small\n', `${'x'.repeat(128 * 1024)}\n`]) {
      let calls = 0;
      await new Promise<void>((resolve, reject) => {
        sink.write(chunk, (err) => {
          calls += 1;
          if (err) reject(err);
          else resolve();
        });
      });
      // Give any stray second invocation a chance to land.
      await new Promise<void>((r) => setImmediate(r));
      callbackCounts.push(calls);
    }

    await new Promise<void>((resolve) => sink.end(() => resolve()));
    expect(callbackCounts).toEqual([1, 1]);
    expect(readFileSync(filePath, 'utf8')).toContain('small');
  });

  it('creates the fixed-path directory and file for the service user only', async () => {
    const filePath = join(rootDir, 'nested', 'error.log');
    const sink = createFixedPathFileStream(filePath);
    await new Promise<void>((resolve) => sink.end('record\n', () => resolve()));

    expect(statSync(join(rootDir, 'nested')).mode & 0o777).toBe(0o700);
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
  });

  it('reports a sink failure on stderr instead of escalating to uncaughtException', async () => {
    // Opening a path that is a directory fails asynchronously with
    // EISDIR — the same event shape as ENOSPC / EACCES on a real disk.
    const targetPath = join(rootDir, 'is-a-directory');
    mkdirSync(targetPath);
    const stderr = captureStderr();

    try {
      const sink = createFixedPathFileStream(targetPath);
      sink.write('record\n');
      // Wait for the failed open to surface. Without the 'error' listener
      // Node rethrows it as an uncaughtException and the process-level
      // net treats that as fatal.
      await vi.waitFor(() => {
        expect(stderr.text()).toContain('log sink');
      });
    } finally {
      stderr.restore();
    }
  });
});

describe('flushFileSinks', () => {
  it('resolves at once when no sink is open', async () => {
    await expect(flushFileSinks(1_000)).resolves.toBeUndefined();
  });

  it('puts a record on disk without closing the sink', async () => {
    const { stream, logger, end } = routed({ botId: 'bot-F' });
    try {
      logger.info('before exit');
      // The append stream opens its file asynchronously, so nothing is
      // readable yet; this is what a `process.exit` right after the write
      // would discard.
      const file = join(rootDir, 'bot-F', `${dateKey(new Date())}.log`);
      expect(existsSync(file) ? readFileSync(file, 'utf8') : '').toBe('');

      await flushFileSinks(5_000);

      expect(readFileSync(file, 'utf8')).toContain('before exit');
      expect(stream.writable).toBe(true);
    } finally {
      await end();
    }
  });

  it('stops tracking a sink once it is closed', async () => {
    const { logger, end } = routed({ botId: 'bot-G' });
    logger.info('closed');
    await end();
    await expect(flushFileSinks(1_000)).resolves.toBeUndefined();
  });
});
