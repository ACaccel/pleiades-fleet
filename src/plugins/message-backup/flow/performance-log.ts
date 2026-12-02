import type { PipelineSnapshot } from './pipeline';
import type { RestTelemetrySnapshot } from './rest-telemetry';
import type { ArchiveScheduler } from './scheduler';

type SchedulerSnapshot = ReturnType<ArchiveScheduler['snapshot']>;

/**
 * Fields of the cumulative `Archive pipeline performance` log, written at most
 * once per 30 seconds on saved checkpoints and, with the same fields, when
 * `Archive worker performance` closes at shutdown.
 *
 * - `pipeline`: the staging budget, reserved and waiting per lane, its peaks and
 *   total queue wait. `grown` counts reaction responses larger than their
 *   initial reservation estimate and `grownWaited` those that had to wait for
 *   room; a growing `grown` means the estimate is too small for the guild. A
 *   full reservation queue refuses new reads with a backpressure error, which
 *   retries the source.
 * - `stages`: `count`, `durationMs` and `bytes` per stage. Stage timings
 *   overlap, so they must not be summed as wall time.
 * - `scheduler`: requests running and queued for admission, channel routes held
 *   by an announced wait, and `backgroundLimit` while invalid-request
 *   protection slows background reads.
 * - `rateLimits`: 429 responses by Discord scope, SDK rate-limit waits and
 *   `invalidLast10Minutes`, the 401, 403 and non-shared 429 responses that count
 *   toward Discord's invalid-request limit for this process's REST manager.
 *
 * `@discordjs/rest` runs every reaction read of a channel one after another, so
 * a message refreshes at most two lists at once and parallel reaction reads come
 * from other channels. Persistent `reactionWaiting` means the reaction lane, not
 * the reader count, limits throughput; growing `globalWaitMs` or `global429`
 * means Discord's limit does. The shutdown log adds one `writers` entry per
 * guild with flat `writer*` and `inboxWriter*` counters.
 */
export interface ArchivePerformanceLog {
  readonly pipeline: Omit<PipelineSnapshot, 'stages'>;
  readonly stages: PipelineSnapshot['stages'];
  readonly scheduler: {
    readonly active: number;
    readonly queued: number;
    readonly background: number;
    readonly waitingResources: number;
    readonly globalWait: boolean;
    /** Present while invalid requests throttle background reads (see `ARCHIVE_INVALID_REQUESTS`). */
    readonly backgroundLimit?: number;
  };
  /** 429 responses by Discord scope (`user` is the per-route limit) and SDK queue-delay waits. */
  readonly rateLimits: {
    readonly responses: number;
    readonly global429: number;
    readonly route429: number;
    readonly shared429: number;
    readonly unknown429: number;
    readonly waitEvents: number;
    readonly waitMs: number;
    readonly globalWaitMs: number;
    readonly routeWaitMs: number;
    readonly invalidLast10Minutes: number;
  };
}

/**
 * The cumulative owner diagnostics of `Archive pipeline performance`.
 *
 * The logger's scrubber replaces every value four levels below the log root, so no
 * number may sit deeper than three levels (`stages.fetch.count`). Raw telemetry keeps
 * its own nesting; this view flattens it instead of weakening the scrubber.
 */
export const archivePerformanceLog = (
  pipeline: PipelineSnapshot,
  rest: RestTelemetrySnapshot,
  scheduler: SchedulerSnapshot,
): ArchivePerformanceLog => {
  const { stages, ...budget } = pipeline;
  return {
    pipeline: budget,
    stages,
    scheduler: {
      active: scheduler.active,
      queued: scheduler.queued,
      background: scheduler.background,
      waitingResources: scheduler.waitingResources,
      globalWait: scheduler.globalWaitUntil !== undefined,
      ...(scheduler.backgroundLimit === undefined
        ? {}
        : { backgroundLimit: scheduler.backgroundLimit }),
    },
    rateLimits: {
      responses: rest.responses,
      global429: rest.actual429.global,
      route429: rest.actual429.user,
      shared429: rest.actual429.shared,
      unknown429: rest.actual429.unknown,
      waitEvents: rest.sdkWaitEvents,
      waitMs: rest.announcedWaitMs,
      globalWaitMs: rest.announcedGlobalWaitMs,
      routeWaitMs: rest.announcedLocalWaitMs,
      invalidLast10Minutes: rest.invalidResponsesLast10Minutes,
    },
  };
};

/** Counters of one archive serial writer (see `ArchiveSerialWriter.snapshot`). */
export interface ArchiveWriterCounters {
  readonly pending: number;
  readonly peakPending: number;
  readonly completed: number;
  readonly failed: number;
  readonly queueWaitMs: number;
  readonly operationMs: number;
  readonly drainMs: number;
}
type Prefixed<P extends string> = {
  readonly [K in keyof ArchiveWriterCounters as `${P}${Capitalize<K>}`]: number;
};
export type ArchiveWriterPerformanceLog = { readonly guildId: string } & Prefixed<'writer'> &
  Prefixed<'inboxWriter'>;

const prefixed = <P extends string>(prefix: P, counters: ArchiveWriterCounters): Prefixed<P> =>
  Object.fromEntries(
    Object.entries(counters).map(([key, value]) => [
      `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`,
      value,
    ]),
  ) as Prefixed<P>;

/**
 * One guild's writer counters in `Archive worker performance`, flattened
 * (`writers[0].writerPending`, `writers[0].inboxWriterPending`) so they stay above
 * the logger scrubber's depth limit.
 */
export const archiveWriterPerformanceLog = (
  guildId: string,
  writer: ArchiveWriterCounters,
  inboxWriter: ArchiveWriterCounters,
): ArchiveWriterPerformanceLog => ({
  guildId,
  ...prefixed('writer', writer),
  ...prefixed('inboxWriter', inboxWriter),
});
