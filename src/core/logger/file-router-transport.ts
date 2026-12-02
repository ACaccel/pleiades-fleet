/**
 * In-process file-routing sink for pino: each JSON Lines record goes to a
 * file chosen from its `guildId`, rotating at local midnight.
 *
 * The sink is a `Writable` in a {@link import('pino').multistream}, not a
 * worker-thread transport, and that is deliberate: it shares the bot's event
 * loop so `installProcessHandlers` can close every cached fd on the same tick
 * during shutdown, and `pino-abstract-transport` needs a JS worker entry point
 * that is awkward under `ts-node`.
 *
 * Routing: records with `guildId` go to
 * `<rootDir>/<bot>/<guildId>/<YYYY-MM-DD>.log`; others to
 * `<rootDir>/<bot>/<YYYY-MM-DD>.log`. One sink serves one bot process, so the
 * bot comes from the sink's options. The guild comes from pino's write-time
 * metadata (the call's merge object, then the logger's bindings) rather than
 * from parsing each serialized record; the record is written as serialized,
 * minus the root logger's `bot` binding, which the directory already names.
 *
 * `time` stays pino's UTC ISO so files read unambiguously across time zones;
 * only file selection uses local time. Streams of a past day are closed at
 * local midnight and on the first record of a new day. When `retentionDays`
 * is set the stream also runs {@link startLogRetention} over `rootDir`.
 */
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';

import { symbols, type StreamEntry } from 'pino';

import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../config/file-modes';
import { startLogRetention, type LogRetention } from './log-retention';
import { toError } from '../errors';

interface FileRouterOptions {
  /** Root directory under which `<botId>[/<guildId>]/<date>.log` lives. */
  readonly rootDir: string;
  /** The bot this process runs; the logger's `bot` binding. */
  readonly botId: string;
  /**
   * Delete dated log files older than this many local days, once at
   * start and then daily, for as long as the stream is open. Omitted or
   * `0` disables retention.
   */
  readonly retentionDays?: number;
}

interface CachedStream {
  /** `YYYY-MM-DD` of the local-time day the stream was opened on. */
  date: string;
  stream: WriteStream;
}

/**
 * Format a `Date` as `YYYY-MM-DD` using the operator's local timezone.
 * `getMonth()` is 0-based so the `+1` is intentional.
 */
const localDateKey = (now: Date): string => {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

/** Directory names a record may select; anything else stays in the bot-level file. */
const PATH_SEGMENT = /^[\w-]+$/;

const targetFilePath = (
  rootDir: string,
  botId: string,
  guildId: string | undefined,
  date: string,
): string =>
  guildId === undefined
    ? join(rootDir, botId, `${date}.log`)
    : join(rootDir, botId, guildId, `${date}.log`);

/** Milliseconds until one second past the next local midnight. */
const untilNextLocalDay = (now: Date): number => {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  return next.getTime() - now.getTime();
};

/**
 * The write-time metadata pino sets on a stream that asks for it: the call's
 * merge object and the (child) logger that wrote the record.
 */
interface PinoWriteMetadata {
  lastObj?: unknown;
  lastLogger?: { bindings?: () => Record<string, unknown> };
}

const guildIdOf = (value: unknown): string | undefined =>
  typeof value === 'string' && PATH_SEGMENT.test(value) ? value : undefined;

/** Guild bindings per logger instance: `bindings()` parses JSON, so read each logger once. */
const boundGuilds = new WeakMap<object, string | undefined>();

const routeGuild = (meta: PinoWriteMetadata): string | undefined => {
  const merged = meta.lastObj;
  if (typeof merged === 'object' && merged !== null && 'guildId' in merged) {
    const guildId = guildIdOf(merged.guildId);
    if (guildId !== undefined) return guildId;
  }
  const logger = meta.lastLogger;
  if (logger === undefined) return undefined;
  if (!boundGuilds.has(logger)) boundGuilds.set(logger, guildIdOf(logger.bindings?.().guildId));
  return boundGuilds.get(logger);
};

/**
 * Report a file-sink failure on stderr.
 *
 * Deliberately not routed through the logger: the logger is the thing
 * that just failed, so re-entering it would either loop or drop the
 * report. stderr is the one sink that is still available.
 */
/**
 * How long a failed sink target is left alone before the next record
 * tries to reopen it.
 */
const SINK_RETRY_COOLDOWN_MS = 60_000;

const reportSinkFailure = (filePath: string, err: unknown): void => {
  const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  process.stderr.write(
    `file-router-transport: log sink ${filePath} failed (${reason}); ` +
      'continuing without it. Records still reach the other configured streams.\n',
  );
};

/**
 * Open an append stream, routing its `'error'` event to `onError`.
 *
 * A disk-level failure (ENOSPC, EACCES, an unmounted volume) surfaces
 * as an `'error'` event. With no listener Node rethrows it as an
 * `uncaughtException`, which `installProcessHandlers` classifies as
 * fatal — a full disk would take the whole bot down. Attaching a
 * listener is what turns that into a degraded file sink.
 */
const reportRetentionFailure = (path: string, err: unknown, failures: number): void => {
  const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  process.stderr.write(
    `file-router-transport: log retention failed at ${path} (${reason}); ` +
      `${failures} failure(s) this pass. Retrying at the next scheduled pass.\n`,
  );
};

const openStream = (filePath: string, onError: (err: Error) => void): WriteStream => {
  mkdirSync(dirname(filePath), { recursive: true, mode: PRIVATE_DIR_MODE });
  const stream = createWriteStream(filePath, {
    flags: 'a',
    encoding: 'utf8',
    mode: PRIVATE_FILE_MODE,
  });
  stream.on('error', onError);
  return stream;
};

const endStreamAsync = (stream: WriteStream): Promise<void> =>
  new Promise<void>((resolve) => {
    // Resolve on `close` unconditionally; an already-errored stream
    // would otherwise stall shutdown waiting for a callback that will
    // never fire.
    stream.once('close', () => {
      resolve();
    });
    stream.end();
  });

/**
 * Flush hooks of every open file-router stream. A module-level registry
 * keeps the {@link Logger} surface free of a flush method while still
 * letting a process that is about to call `process.exit` drain the
 * buffered file writes (see {@link flushFileSinks}).
 */
const liveFlushers = new Set<() => Promise<void>>();

/**
 * Wait until every record written so far to an open file-router sink has
 * reached its file, or `timeoutMs` has elapsed. Never rejects and never
 * closes a sink.
 *
 * `fs.WriteStream` opens its file and writes asynchronously, so a record
 * logged right before `process.exit` is otherwise lost. Callers on a
 * fatal exit path await this first; the bound keeps a stuck disk from
 * holding the exit.
 */
export const flushFileSinks = async (timeoutMs: number): Promise<void> => {
  if (liveFlushers.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
  try {
    await Promise.race([
      Promise.all(Array.from(liveFlushers, (flush) => flush())).then(() => undefined),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * Build a pino-compatible `Writable` that routes each JSON Lines
 * record to a per-guild file with local-date rotation. Pass the
 * returned stream into `pino.multistream(...)` alongside any other
 * targets (pretty console, alternate sinks). A record written without
 * pino's metadata (not through a logger) goes to the bot-level file.
 */
export const createFileRouterStream = (options: FileRouterOptions): Writable => {
  if (typeof options.rootDir !== 'string' || options.rootDir.length === 0) {
    throw new Error(
      'file-router-transport: rootDir option is required and must be a non-empty string',
    );
  }
  if (!PATH_SEGMENT.test(options.botId)) {
    throw new Error('file-router-transport: botId must be a non-empty directory name');
  }
  const { rootDir, botId } = options;
  /** The `bot` binding exactly as pino serializes the root logger's `base`. */
  const botField = `,"bot":${JSON.stringify(botId)}`;
  const cache = new Map<string, CachedStream>();
  /**
   * Guild (`''` for the bot-level file) -> earliest time the sink may retry
   * it. A persistent failure (ENOSPC, a revoked mount) would otherwise
   * re-open the file and re-report on *every* record, turning one disk
   * problem into an unbounded stderr flood at log volume.
   */
  const retryAfter = new Map<string, number>();
  // Owned by the stream so closing the sink also stops the schedule; the
  // timer is unref'd and must never outlive `final` / `destroy`.
  const retention: LogRetention | undefined =
    options.retentionDays !== undefined && options.retentionDays > 0
      ? startLogRetention({
          rootDir,
          retentionDays: options.retentionDays,
          onFailure: reportRetentionFailure,
        })
      : undefined;

  let today = localDateKey(new Date());
  /** Close every stream opened on an earlier day, so idle guilds release their fd. */
  const sweep = (date: string): void => {
    today = date;
    for (const [key, entry] of cache) {
      if (entry.date === date) continue;
      cache.delete(key);
      void endStreamAsync(entry.stream);
    }
  };
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSweep = (): void => {
    sweepTimer = setTimeout(() => {
      sweep(localDateKey(new Date()));
      scheduleSweep();
    }, untilNextLocalDay(new Date()));
    sweepTimer.unref();
  };
  scheduleSweep();
  const stopSweep = (): void => {
    if (sweepTimer !== undefined) clearTimeout(sweepTimer);
    sweepTimer = undefined;
  };

  /**
   * Return the cached stream for the guild, opening or rotating it as
   * needed. Returns `undefined` when the target cannot be opened — the sink
   * degrades rather than propagating a disk failure into the caller's write
   * path.
   */
  const openOrRefresh = (guildId: string | undefined): CachedStream | undefined => {
    const key = guildId ?? '';
    const date = localDateKey(new Date());
    if (date !== today) sweep(date);
    const existing = cache.get(key);
    if (existing !== undefined) return existing;
    const backoffUntil = retryAfter.get(key);
    if (backoffUntil !== undefined && Date.now() < backoffUntil) return undefined;
    const filePath = targetFilePath(rootDir, botId, guildId, date);
    let fresh: CachedStream;
    try {
      fresh = {
        date,
        // The `'error'` listener fires asynchronously, so `fresh` is
        // always assigned by the time this closure runs.
        stream: openStream(filePath, (err) => {
          reportSinkFailure(filePath, err);
          retryAfter.set(key, Date.now() + SINK_RETRY_COOLDOWN_MS);
          // Evict only if this is still the live entry: a day rollover
          // may already have replaced it, and dropping the successor
          // would lose a healthy stream.
          if (cache.get(key) === fresh) cache.delete(key);
        }),
      };
    } catch (err: unknown) {
      // `mkdirSync` / `createWriteStream` throw synchronously on a
      // permission or space failure.
      reportSinkFailure(filePath, err);
      retryAfter.set(key, Date.now() + SINK_RETRY_COOLDOWN_MS);
      return undefined;
    }
    cache.set(key, fresh);
    return fresh;
  };

  // A zero-length write completes only after every earlier write to the
  // same stream, including the one waiting for the file to open. An
  // errored or destroyed stream completes it with an error, which is
  // ignored: the failure is already reported and there is nothing left
  // to wait for.
  const flush = (): Promise<void> =>
    Promise.all(
      Array.from(
        cache.values(),
        ({ stream }) =>
          new Promise<void>((resolve) => {
            stream.write('', () => {
              resolve();
            });
          }),
      ),
    ).then(() => undefined);
  liveFlushers.add(flush);

  const sink = new Writable({
    decodeStrings: false,
    // pino writes one serialized record per call and sets the metadata just
    // before it, and this callback runs synchronously inside that call.
    write(chunk: string | Buffer, _enc, cb): void {
      const record = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const target = openOrRefresh(routeGuild(this as PinoWriteMetadata));
      // A degraded sink (target could not be opened) has already reported
      // on stderr; the other configured streams still carry the record.
      if (target !== undefined) {
        const at = record.indexOf(botField);
        target.stream.write(
          at === -1 ? record : record.slice(0, at) + record.slice(at + botField.length),
        );
      }
      cb();
    },
    destroy(err, cb): void {
      // `destroy` skips `final`, so stop the schedules here too.
      retention?.stop();
      stopSweep();
      liveFlushers.delete(flush);
      cb(err);
    },
    final(cb): void {
      // Close every cached stream; `Promise.all` is awaited inline so the
      // pino flush path sees a clean shutdown.
      retention?.stop();
      stopSweep();
      liveFlushers.delete(flush);
      const streams = Array.from(cache.values()).map((c) => c.stream);
      cache.clear();
      Promise.all(streams.map((s) => endStreamAsync(s)))
        .then(() => {
          cb();
        })
        .catch((err: unknown) => {
          cb(toError(err));
        });
    },
  });
  // Ask pino (and multistream) to publish each record's metadata on the sink.
  Object.assign(sink, { [symbols.needsMetadataGsym]: true });
  return sink;
};

/**
 * Composition-root-facing factory. Build a {@link StreamEntry} suitable
 * for `createLogger({ extraStreams: [createFileSink({ rootDir, level })] })`.
 *
 * Kept separate from {@link createFileRouterStream} so the composition
 * root has a single, opt-in entry point that returns the exact shape
 * `createLogger` expects (a `StreamEntry`, not a bare `Writable`).
 * `core/logger/logger.ts` does NOT import this — callers wire it from
 * outside the logger module so `createLogger` itself stays free of
 * file-system concerns.
 */
export const createFileSink = (options: {
  readonly rootDir: string;
  readonly botId: string;
  readonly level: StreamEntry['level'];
  readonly retentionDays?: number;
}): StreamEntry => ({
  level: options.level,
  stream: createFileRouterStream({
    rootDir: options.rootDir,
    botId: options.botId,
    ...(options.retentionDays !== undefined ? { retentionDays: options.retentionDays } : {}),
  }),
});

/**
 * Build a pino-compatible `Writable` that appends every record it
 * receives to a single fixed file path. Unlike
 * {@link createFileRouterStream}, no `bot` / `guildId` routing happens
 * — every line lands in the same file. The pino multistream `level`
 * filter is the gate that decides which records reach this sink.
 *
 * Designed for the ops-tool use case where the operator wants a
 * dedicated `error.log` that they can `cat` directly without
 * filtering a per-day routed log. Pair it with `level: 'error'` on
 * the {@link StreamEntry} so only `error` / `fatal` records arrive.
 *
 * Records are written verbatim. The router's `bot`-stripping behaviour
 * is specific to its path-encoding contract; a flat append sink has no
 * such contract.
 */
export const createFixedPathFileStream = (filePath: string): Writable => {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new Error(
      'file-router-transport: filePath option is required and must be a non-empty string',
    );
  }
  mkdirSync(dirname(filePath), { recursive: true, mode: PRIVATE_DIR_MODE });
  const stream = createWriteStream(filePath, {
    flags: 'a',
    encoding: 'utf8',
    mode: PRIVATE_FILE_MODE,
  });
  // Same degrade policy as the routed sink: report a disk failure on
  // stderr instead of letting the unhandled `'error'` event escalate to
  // a fatal `uncaughtException`.
  stream.on('error', (err) => {
    reportSinkFailure(filePath, err);
  });
  return new Writable({
    decodeStrings: false,
    write(chunk: string | Buffer, _enc, cb): void {
      // One callback, invoked exactly once by Node when the chunk is
      // flushed or the write fails, and it doubles as the backpressure
      // signal. The failure itself is reported by the `'error'` listener
      // above, so the callback completes the write unconditionally: a
      // failed log write must not fail the logger that produced it.
      stream.write(chunk, () => {
        cb();
      });
    },
    final(cb): void {
      stream.once('close', () => {
        cb();
      });
      stream.end();
    },
  });
};
