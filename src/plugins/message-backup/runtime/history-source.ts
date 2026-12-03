import { Routes, type Client, type GuildBasedChannel } from 'discord.js';
import { historyBefore } from '../flow/history-boundary';
import type { ArchivePipelineBudget } from '../flow/pipeline';
import type { ArchiveHistoryCheckpoint as HistoryCheckpoint } from '../../../core/archive/types';
import { ARCHIVE_LIMITS } from '../../../core/archive/limits';
import { snowflakeAt, snowflakeTimestamp } from '../../../core/archive/normalize';
import type { HistoryActivity, HistoryHooks, HistorySourceStep } from './history-hooks';

/** Messages per Discord history request. */
const PAGE_LIMIT = 100;

const cancelled = (): Error => new Error('Archive scan cancelled');

/**
 * Exclusive lower bound of an incremental source scan: the overlap window before the
 * source watermark, or before `rescanFrom` when that is earlier.
 */
export const incrementalLowerBound = (
  watermark: string,
  overlapMinutes: number,
  rescanFrom?: number,
): string => {
  const overlapMs = overlapMinutes * 60_000;
  const watermarkAt = snowflakeTimestamp(watermark);
  return snowflakeAt(Math.min(watermarkAt, rescanFrom ?? watermarkAt) - overlapMs).toString();
};

/**
 * The checkpoint a source starts from when it has none for this run. An incremental
 * scan of a source with a valid watermark gets a lower bound; a full run, or a source
 * the run carries as full, scans down to the beginning.
 */
export const initialHistoryCheckpoint = (
  hooks: Pick<HistoryHooks, 'runId' | 'cutoff' | 'full' | 'overlapMinutes' | 'rescanFrom'>,
  sourceFull: boolean,
  lastMessageId: string | undefined,
  now: number,
): HistoryCheckpoint => ({
  runId: hooks.runId,
  cutoff: hooks.cutoff,
  before: historyBefore(new Date(hooks.cutoff)),
  complete: false,
  scanned: 0,
  pageSequence: 0,
  startedAt: now,
  ...(!hooks.full && !sourceFull && lastMessageId && /^\d+$/.test(lastMessageId)
    ? { lower: incrementalLowerBound(lastMessageId, hooks.overlapMinutes, hooks.rescanFrom) }
    : {}),
});

/** One validated history page: the messages above the lower bound and the next cursor. */
export interface HistoryPage {
  readonly messages: Record<string, unknown>[];
  readonly oldest: string;
  readonly done: boolean;
}

/**
 * Validates one page read before `before` and keeps the messages above `lower`. A
 * short page or one that reaches `lower` ends the source. Throws on an invalid or
 * repeated ID, a cursor that did not move back, or a full page that cannot advance.
 */
export const parseHistoryPage = (
  messages: readonly Record<string, unknown>[],
  before: string,
  lower: string | undefined,
): HistoryPage => {
  let oldest = before;
  let reachedLower = false;
  const eligible: Record<string, unknown>[] = [];
  const pageIds = new Set<string>();
  for (const raw of messages) {
    if (typeof raw.id !== 'string' || !/^\d+$/.test(raw.id))
      throw new Error('Invalid history message id');
    if (BigInt(raw.id) >= BigInt(before)) throw new Error('History cursor did not advance');
    if (pageIds.has(raw.id)) throw new Error('Duplicate history message id');
    pageIds.add(raw.id);
    if (BigInt(raw.id) < BigInt(oldest)) oldest = raw.id;
    if (lower !== undefined && BigInt(raw.id) <= BigInt(lower)) reachedLower = true;
    else eligible.push(raw);
  }
  const done = messages.length < PAGE_LIMIT || reachedLower;
  if (!done && oldest === before) throw new Error('History pagination stalled');
  return { messages: eligible, oldest, done };
};

/** The checkpoint that acknowledges one consumed page. */
export const advanceHistoryCheckpoint = (
  checkpoint: HistoryCheckpoint,
  page: HistoryPage,
  admitted: number,
  committed: number,
): HistoryCheckpoint => {
  let latest = checkpoint.latest;
  for (const raw of page.messages) {
    const id = raw.id as string;
    if (latest === undefined || BigInt(id) > BigInt(latest)) latest = id;
  }
  return {
    ...checkpoint,
    before: page.oldest,
    complete: page.done,
    scanned: (checkpoint.scanned ?? 0) + committed,
    admitted: (checkpoint.admitted ?? 0) + admitted,
    pageAdmitted: admitted,
    pageSequence: (checkpoint.pageSequence ?? 0) + 1,
    ...(latest === undefined ? {} : { latest }),
  };
};

/** A fetched page that still holds its pipeline reservation. */
interface HeldPage extends HistoryPage {
  readonly release: () => void;
}

// A caught speculative result cannot escape as an unhandled rejection.
type Fetched = { page: HeldPage; error?: never } | { error: unknown; page?: never };

interface HistorySourceScannerOptions {
  readonly client: Client;
  readonly hooks: HistoryHooks;
  readonly pipeline: ArchivePipelineBudget;
  /** Counts messages whose page checkpoint is durable. */
  readonly onCommitted: (count: number) => void;
}

/**
 * Scans one source backwards from its checkpoint, page by page. Each page is
 * consumed, then acknowledged by a durable checkpoint; the next page may be
 * prefetched while the current one is consumed. Backward pages use a fixed upper
 * bound, so live arrivals cannot extend the pass.
 */
export class HistorySourceScanner {
  private readonly fullChannelIds: ReadonlySet<string>;

  public constructor(private readonly options: HistorySourceScannerOptions) {
    this.fullChannelIds = new Set(options.hooks.fullChannelIds ?? []);
  }

  /** Scans `channel`, recording in `position` the step it reached when it throws. */
  public async scan(
    channel: GuildBasedChannel,
    position: { step: HistorySourceStep },
  ): Promise<void> {
    const { hooks, pipeline } = this.options;
    const report = (activity: HistoryActivity): void => {
      position.step = activity.step;
      hooks.onActivity?.(channel.id, activity);
    };
    if (hooks.signal.aborted) throw cancelled();
    const previous = await hooks.load(channel.id);
    let checkpoint: HistoryCheckpoint =
      previous.checkpoint?.runId === hooks.runId
        ? previous.checkpoint
        : initialHistoryCheckpoint(
            hooks,
            this.fullChannelIds.has(channel.id),
            previous.lastMessageId,
            Date.now(),
          );
    if (checkpoint.cutoff !== hooks.cutoff) throw new Error('Archive resume cutoff mismatch');
    if (hooks.signal.aborted) throw cancelled();
    if (checkpoint.complete) {
      hooks.completed?.(channel.id, checkpoint);
      return;
    }
    position.step = 'checkpoint';
    await hooks.checkpoint(channel, checkpoint);
    const local = new AbortController();
    const abort = (): void => local.abort();
    hooks.signal.addEventListener('abort', abort, { once: true });
    if (hooks.signal.aborted) local.abort();
    const lower = checkpoint.lower;
    const fetch = (before: string): Promise<Fetched> =>
      this.fetchPage(channel, before, lower, local.signal).then(
        (page) => ({ page }),
        (error: unknown) => ({ error }),
      );
    let prefetched: Promise<Fetched> | undefined;
    let held: HeldPage | undefined;
    try {
      await hooks.afterPage();
      for (;;) {
        if (local.signal.aborted) throw cancelled();
        report({ step: 'fetching', scanned: checkpoint.scanned ?? 0 });
        const fetched = await (prefetched ?? fetch(checkpoint.before));
        prefetched = undefined;
        if (fetched.page === undefined) throw fetched.error;
        held = fetched.page;
        // Its predecessor bound is known, but the next page remains speculative until this barrier.
        if (!held.done && !local.signal.aborted && hooks.prefetch !== false)
          prefetched = fetch(held.oldest);
        const { admitted, committed } = await this.consume(
          channel,
          held.messages,
          checkpoint.scanned ?? 0,
          local.signal,
          report,
        );
        if (local.signal.aborted) throw cancelled();
        const next = advanceHistoryCheckpoint(checkpoint, held, admitted, committed);
        report({
          step: 'checkpoint',
          pageProcessed: committed,
          pageTotal: held.messages.length,
          scanned: next.scanned,
        });
        const checkpointStarted = Date.now();
        if (local.signal.aborted) throw cancelled();
        // Durable writes and complete reaction generations form one contiguous acknowledged prefix.
        await hooks.checkpoint(channel, next);
        this.options.onCommitted(committed);
        pipeline.record('checkpoint', Date.now() - checkpointStarted);
        checkpoint = next;
        held.release();
        held = undefined;
        hooks.onPipeline?.(pipeline.snapshot());
        await hooks.progress(channel.id, committed, checkpoint);
        await hooks.afterPage();
        if (checkpoint.complete) {
          hooks.completed?.(channel.id, checkpoint);
          return;
        }
      }
    } finally {
      local.abort();
      held?.release();
      const speculative = await prefetched;
      speculative?.page?.release();
      hooks.signal.removeEventListener('abort', abort);
      hooks.onActivity?.(channel.id, undefined);
      hooks.onPipeline?.(pipeline.snapshot());
    }
  }

  /** Reads one page under a pipeline reservation, which the caller releases. */
  private async fetchPage(
    channel: GuildBasedChannel,
    before: string,
    lower: string | undefined,
    signal: AbortSignal,
  ): Promise<HeldPage> {
    const { client, hooks, pipeline } = this.options;
    const release = await pipeline.reserve(ARCHIVE_LIMITS.batchBytes * 2, signal);
    const started = Date.now();
    try {
      if (signal.aborted) throw cancelled();
      const response = await hooks.request(
        `history:${channel.id}:${before}`,
        async () => {
          if (signal.aborted) throw cancelled();
          return client.rest.get(Routes.channelMessages(channel.id), {
            query: new URLSearchParams({ limit: String(PAGE_LIMIT), before }),
            signal,
          });
        },
        signal,
      );
      if (signal.aborted) throw cancelled();
      if (!Array.isArray(response) || response.length > PAGE_LIMIT)
        throw new Error('Invalid Discord history response');
      const messages = response as Record<string, unknown>[];
      const bytes = Buffer.byteLength(JSON.stringify(messages), 'utf8');
      if (bytes > ARCHIVE_LIMITS.batchBytes)
        throw new Error('Archive history page exceeds byte budget');
      // Keep headroom for normalization while returning unused transport capacity to other channels.
      release.shrink(Math.max(1, bytes * 2));
      const page = parseHistoryPage(messages, before, lower);
      pipeline.record('fetch', Date.now() - started, bytes);
      hooks.fetched?.(channel.id, messages.length);
      hooks.onPipeline?.(pipeline.snapshot());
      return { ...page, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * Hands one page to the consumer, as a whole when it takes pages, else message by
   * message. `committed` counts the messages the consumer finished; `admitted`, those
   * it did not reject.
   */
  private async consume(
    channel: GuildBasedChannel,
    messages: readonly Record<string, unknown>[],
    scanned: number,
    signal: AbortSignal,
    report: (activity: HistoryActivity) => void,
  ): Promise<{ admitted: number; committed: number }> {
    const { hooks, pipeline } = this.options;
    report({
      step: 'processing',
      pageProcessed: 0,
      pageTotal: messages.length,
      provisional: true,
      scanned,
    });
    const started = Date.now();
    let admitted = 0;
    let committed = 0;
    if (hooks.consumePage !== undefined) {
      const outcomes = await hooks.consumePage(messages, channel);
      if (outcomes.length !== messages.length)
        throw new Error('Archive page outcome count mismatch');
      admitted = outcomes.filter((accepted) => accepted !== false).length;
      committed = messages.length;
    } else {
      for (const raw of messages) {
        if (signal.aborted) throw cancelled();
        if ((await hooks.consume(raw, channel)) !== false) admitted += 1;
        committed += 1;
        report({
          step: 'processing',
          pageProcessed: committed,
          pageTotal: messages.length,
          provisional: true,
          scanned: scanned + committed,
        });
      }
    }
    pipeline.record('process', Date.now() - started);
    return { admitted, committed };
  }
}
