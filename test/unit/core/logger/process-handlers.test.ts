/**
 * Process-handler installer tests.
 *
 * We verify the install-once contract, the counter side-effects, and the
 * signal-driven graceful shutdown. The termination primitive is injected
 * (`exit`) so the shutdown paths run to completion without tearing down
 * the test runner. The fatal `uncaughtException` handler is invoked
 * directly (emitting the event would also reach the runner's own
 * listener); the paths that do NOT exit — `unhandledRejection` and a
 * *transient-network* `uncaughtException` — return without shutting down.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as LoggerApi from '../../../../src/core/logger';
import { silentLogger } from '../../../fixtures/runtime';

type LoggerModule = typeof LoggerApi;

/**
 * The installer keeps install-once state for the process, so each case
 * loads a fresh copy of the logger module (installer and file sinks
 * together, as production wires them).
 */
let fresh: LoggerModule;
beforeEach(async () => {
  vi.resetModules();
  fresh = await import('../../../../src/core/logger');
});

const installProcessHandlers: LoggerModule['installProcessHandlers'] = (input) =>
  fresh.installProcessHandlers(input);
const createLogger: LoggerModule['createLogger'] = (input) => fresh.createLogger(input);
const createFileSink: LoggerModule['createFileSink'] = (options) => fresh.createFileSink(options);

const noopShutdown = async (): Promise<void> => undefined;

/** Yield long enough for the shutdown promise chain's `.finally` to run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((r) => setImmediate(r));
  }
};

const TRACKED_EVENTS = ['unhandledRejection', 'uncaughtException', 'SIGINT', 'SIGTERM'] as const;

describe('installProcessHandlers', () => {
  // Snapshot and restore rather than `removeAllListeners`: the runner
  // registers its own handlers on these events in this fork, and
  // stripping them would leak across test files.
  type AnyListener = (...args: never[]) => void;
  const listenersOf = (event: string): AnyListener[] =>
    (process.listeners as unknown as (e: string) => AnyListener[])(event);
  let baseline: Map<string, AnyListener[]>;

  beforeEach(() => {
    baseline = new Map(TRACKED_EVENTS.map((e) => [e, [...listenersOf(e)]]));
  });

  afterEach(() => {
    for (const event of TRACKED_EVENTS) {
      const keep = new Set(baseline.get(event) ?? []);
      for (const listener of listenersOf(event)) {
        if (!keep.has(listener)) {
          (process.removeListener as unknown as (e: string, l: AnyListener) => void)(
            event,
            listener,
          );
        }
      }
    }
  });

  it('only attaches handlers once across repeated install calls (idempotent)', () => {
    const logger = silentLogger();
    // Vitest installs its own listeners on these events; measure the
    // delta our installer contributes rather than the absolute count.
    const baselineRejection = process.listenerCount('unhandledRejection');
    const baselineException = process.listenerCount('uncaughtException');
    const baselineSigint = process.listenerCount('SIGINT');
    const baselineSigterm = process.listenerCount('SIGTERM');
    installProcessHandlers({ logger, gracefulShutdown: noopShutdown });
    const afterFirstRejection = process.listenerCount('unhandledRejection');
    const afterFirstException = process.listenerCount('uncaughtException');
    expect(afterFirstRejection - baselineRejection).toBe(1);
    expect(afterFirstException - baselineException).toBe(1);
    expect(process.listenerCount('SIGINT') - baselineSigint).toBe(1);
    expect(process.listenerCount('SIGTERM') - baselineSigterm).toBe(1);
    installProcessHandlers({ logger, gracefulShutdown: noopShutdown });
    expect(process.listenerCount('unhandledRejection')).toBe(afterFirstRejection);
    expect(process.listenerCount('uncaughtException')).toBe(afterFirstException);
    expect(process.listenerCount('SIGINT') - baselineSigint).toBe(1);
    expect(process.listenerCount('SIGTERM') - baselineSigterm).toBe(1);
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    '%s runs the graceful shutdown and then exits 0',
    async (signal) => {
      const logger = silentLogger();
      const exitCodes: number[] = [];
      let shutdownCalls = 0;
      installProcessHandlers({
        logger,
        gracefulShutdown: async () => {
          shutdownCalls += 1;
        },
        exit: (code) => exitCodes.push(code),
      });

      process.emit(signal, signal);
      await flush();

      expect(shutdownCalls).toBe(1);
      expect(exitCodes).toEqual([0]);
    },
  );

  it('exits immediately on a second SIGINT instead of waiting for the in-flight shutdown', async () => {
    const logger = silentLogger();
    const exitCodes: number[] = [];
    let shutdownCalls = 0;
    let releaseShutdown: () => void = () => {};
    const shutdownGate = new Promise<void>((resolve) => {
      releaseShutdown = resolve;
    });
    installProcessHandlers({
      logger,
      gracefulShutdown: async () => {
        shutdownCalls += 1;
        await shutdownGate;
      },
      exit: (code) => exitCodes.push(code),
    });

    process.emit('SIGINT', 'SIGINT');
    await flush();
    // The first shutdown is still hanging on the gate, so nothing exited yet.
    expect(exitCodes).toEqual([]);

    process.emit('SIGINT', 'SIGINT');
    // The second signal must not wait for the gate.
    expect(exitCodes).toEqual([1]);
    // ...and must not start a second teardown.
    expect(shutdownCalls).toBe(1);

    releaseShutdown();
    await flush();
    expect(shutdownCalls).toBe(1);
  });

  it('exits non-zero when the graceful shutdown itself throws', async () => {
    const logger = silentLogger();
    const exitCodes: number[] = [];
    installProcessHandlers({
      logger,
      gracefulShutdown: () => {
        throw new Error('teardown exploded');
      },
      exit: (code) => exitCodes.push(code),
    });

    process.emit('SIGTERM', 'SIGTERM');
    await flush();

    // The port may still be bound and the connections may still be
    // open, so this is not the clean stop the signal asked for.
    expect(exitCodes).toEqual([1]);
  });

  it('escalates the exit status when a fatal fault lands during a clean shutdown', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const logger = silentLogger();
    const exitCodes: number[] = [];
    let releaseShutdown: () => void = () => {};
    const shutdownGate = new Promise<void>((resolve) => {
      releaseShutdown = resolve;
    });
    installProcessHandlers({
      logger,
      gracefulShutdown: () => shutdownGate,
      exit: (code) => exitCodes.push(code),
    });

    process.emit('SIGTERM', 'SIGTERM');
    await flush();
    // A genuine crash mid-teardown must not be reported to the
    // supervisor as the clean stop the signal started.
    process.emit('uncaughtException', new Error('genuine defect'));
    releaseShutdown();
    await flush();

    expect(exitCodes).toEqual([1]);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('genuine defect'));
    stderr.mockRestore();
  });

  it('logs each unhandledRejection with a running count, without exiting', async () => {
    const logger = { ...silentLogger(), error: vi.fn() };
    installProcessHandlers({ logger, gracefulShutdown: noopShutdown });
    process.emit('unhandledRejection', new Error('test'), Promise.resolve());
    process.emit('unhandledRejection', new Error('again'), Promise.resolve());
    // Allow microtasks to flush.
    await new Promise<void>((r) => setImmediate(r));
    expect(logger.error.mock.calls.map(([fields]) => fields)).toEqual([
      expect.objectContaining({ unhandledRejectionCount: 1 }),
      expect.objectContaining({ unhandledRejectionCount: 2 }),
    ]);
  });

  it('downgrades a transient-network uncaughtException: counts it, never shuts down', async () => {
    const logger = { ...silentLogger(), error: vi.fn() };
    let shutdownCalls = 0;
    installProcessHandlers({
      logger,
      gracefulShutdown: async () => {
        shutdownCalls += 1;
      },
    });
    // The exact crash signature: ECONNRESET / "socket hang up". The
    // handler returns before arming the shutdown timer, so emitting it
    // here is safe — the runner is not torn down.
    const err = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    process.emit('uncaughtException', err);
    await new Promise<void>((r) => setImmediate(r));
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ transientNetworkErrorCount: 1 }),
      expect.stringContaining('transient network error'),
    );
    expect(shutdownCalls).toBe(0);
  });

  describe('fatal exit with a file-only logger', () => {
    let logDir: string;
    let stderrChunks: string[];

    beforeEach(() => {
      logDir = mkdtempSync(join(tmpdir(), 'process-handlers-'));
      stderrChunks = [];
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk));
        return true;
      }) as typeof process.stderr.write);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
      rmSync(logDir, { recursive: true, force: true });
    });

    /** What production builds when `LOG_DIR` is set: JSON to files, nothing on stdout. */
    const fileOnlyLogger = () =>
      createLogger({
        level: 'info',
        pretty: false,
        base: { bot: 'bot-X' },
        extraStreams: [createFileSink({ rootDir: logDir, botId: 'bot-X', level: 'info' })],
      });

    const readLog = (): string => {
      const [file] = readdirSync(join(logDir, 'bot-X'));
      return file === undefined ? '' : readFileSync(join(logDir, 'bot-X', file), 'utf8');
    };

    const installAndGetUncaughtHandler = (
      input: Parameters<typeof installProcessHandlers>[0],
    ): ((err: Error) => void) => {
      const before = new Set(listenersOf('uncaughtException'));
      installProcessHandlers(input);
      const ours = listenersOf('uncaughtException').filter((l) => !before.has(l));
      return ours[0] as unknown as (err: Error) => void;
    };

    const listenersOf = (event: string): ((...args: never[]) => void)[] =>
      (process.listeners as unknown as (e: string) => ((...args: never[]) => void)[])(event);

    it('writes the fatal uncaughtException to stderr and the log file before exiting', async () => {
      let logged = '';
      const exited = new Promise<number>((resolve) => {
        const handler = installAndGetUncaughtHandler({
          logger: fileOnlyLogger(),
          gracefulShutdown: noopShutdown,
          exit: (code) => {
            logged = readLog();
            resolve(code);
          },
        });
        handler(new Error('boom https://u:hunter2@db.example/x'));
      });

      await expect(exited).resolves.toBe(1);

      const lines = stderrChunks.join('').trimEnd().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({
        levelLabel: 'fatal',
        event: 'uncaught_exception',
        message: expect.stringContaining('boom'),
        stack: expect.stringContaining('boom'),
      });
      expect(stderrChunks.join('')).not.toContain('hunter2');
      expect(logged).toContain('uncaughtException; initiating graceful shutdown');
      expect(logged).not.toContain('hunter2');
    });

    it('writes the hard-timeout fatal to stderr and the log file before forcing exit', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let logged = '';
      const exited = new Promise<number>((resolve) => {
        const handler = installAndGetUncaughtHandler({
          logger: fileOnlyLogger(),
          gracefulShutdown: () => new Promise<void>(() => undefined),
          exit: (code) => {
            logged = readLog();
            resolve(code);
          },
        });
        handler(new Error('hang'));
      });

      await vi.advanceTimersByTimeAsync(5_000);
      await expect(exited).resolves.toBe(1);

      const events = stderrChunks
        .join('')
        .trimEnd()
        .split('\n')
        .map((l) => (JSON.parse(l) as { event: string }).event);
      expect(events).toEqual(['uncaught_exception', 'graceful_shutdown_timeout']);
      expect(logged).toContain('graceful shutdown hit hard timeout; forcing exit');
    });
  });
});
