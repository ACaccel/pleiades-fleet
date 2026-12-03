import { randomUUID } from 'node:crypto';
import type { GuildBasedChannel } from 'discord.js';
import type { Logger } from '../../../core/logger';
import type { HistoryHooks, HistoryResult, HistorySourceStep } from './history-hooks';
import {
  archiveSourceRetryDelay,
  classifyArchiveSourceFailure,
  type ArchiveSourceRetryPolicy,
} from './source-failure';

interface HistoryLedgerOptions {
  readonly guildId: string;
  readonly logger: Logger;
  readonly retry: ArchiveSourceRetryPolicy;
  readonly hooks: Pick<HistoryHooks, 'signal' | 'failed' | 'knownChannelIds'>;
}

/**
 * The state one history scan keeps across its sweeps: counts, issues and gaps,
 * completed and known sources, and each source's failures. A source's blocking
 * issues stay open until it completes, or until an inventory confirms the access
 * loss or deletion that failed it as a known gap.
 */
export class HistoryScanLedger {
  private readonly result: HistoryResult = { scanned: 0, channels: 0, issues: [], gaps: [] };
  private readonly completed = new Set<string>();
  private readonly known: Set<string>;
  /**
   * Blocking failures of one source that its later completion resolves (a failed
   * scan or revalidation), keyed by source; other issues stay in `result.issues`.
   */
  private readonly sourceIssues = new Map<string, Set<string>>();
  /** Sources whose last failure was a lost access or a deletion. */
  private readonly inaccessible = new Set<string>();
  /** Failed attempts and the trace ID of each failing source, kept across sweeps. */
  private readonly failures = new Map<string, { attempts: number; traceId: string }>();
  /** Failed attempts per source in the current sweep, bounded by `retry.attempts`. */
  private sweepFailures = new Map<string, number>();

  public constructor(private readonly options: HistoryLedgerOptions) {
    this.known = new Set(options.hooks.knownChannelIds ?? []);
  }

  /** Sources seen by this or an earlier scan; revalidated when an inventory misses them. */
  public get knownIds(): ReadonlySet<string> {
    return this.known;
  }

  public addKnown(channelId: string): void {
    this.known.add(channelId);
  }

  public forgetKnown(channelId: string): void {
    this.known.delete(channelId);
  }

  public isCompleted(channelId: string): boolean {
    return this.completed.has(channelId);
  }

  /** A blocking issue that retrying the same cutoff may resolve. */
  public issue(issue: string): void {
    this.result.issues.push(issue);
  }

  /** A known coverage gap that retrying cannot close. */
  public gap(gap: string): void {
    this.result.gaps.push(gap);
  }

  /** A blocking issue of one source, resolved when the source completes. */
  public sourceIssue(channelId: string, issue: string): void {
    const issues = this.sourceIssues.get(channelId) ?? new Set<string>();
    issues.add(issue);
    this.sourceIssues.set(channelId, issues);
  }

  /**
   * A source that failed because its access was lost or it was deleted, and that a
   * later inventory confirms as a permission gap or deletion, is a known gap: its
   * failure no longer blocks the run.
   */
  public confirmGap(channelId: string): void {
    if (!this.inaccessible.delete(channelId)) return;
    this.sourceIssues.delete(channelId);
  }

  /** Messages whose page checkpoint is durable. */
  public committed(count: number): void {
    this.result.scanned += count;
  }

  /** Starts a sweep: every source gets its full in-sweep retries again. */
  public beginSweep(): void {
    this.sweepFailures = new Map();
  }

  /** Records a completed source, closing its issues and failures. */
  public succeeded(channelId: string): void {
    this.completed.add(channelId);
    this.result.channels += 1;
    this.sourceIssues.delete(channelId);
    this.inaccessible.delete(channelId);
    const failed = this.failures.get(channelId);
    if (failed !== undefined)
      this.options.logger.info(
        {
          guildId: this.options.guildId,
          channelId,
          attempts: failed.attempts + 1,
          traceId: failed.traceId,
        },
        'Archive source recovered after a failed attempt',
      );
    this.failures.delete(channelId);
  }

  /**
   * Records a failed source attempt and returns the wait before its next attempt, or
   * `undefined` when it does not run again in this sweep. Transient failures run
   * again from the source's checkpoint, behind the sources still waiting; the
   * verification sweep retries a source that exhausted them.
   */
  public failed(
    channel: GuildBasedChannel,
    step: HistorySourceStep,
    error: unknown,
  ): number | undefined {
    const { hooks, logger, retry } = this.options;
    const reason = String(error);
    const kind = classifyArchiveSourceFailure(error, hooks.signal);
    if (kind === 'stopped') {
      // An interrupted source stays uncovered: the issue keeps a pause or preemption
      // partial (a stop or shutdown ends the run cancelled regardless).
      this.sourceIssue(channel.id, `${channel.id}: ${reason}`);
      hooks.failed?.(reason);
      return undefined;
    }
    const previous = this.failures.get(channel.id);
    const attempts = (previous?.attempts ?? 0) + 1;
    const traceId = previous?.traceId ?? randomUUID().slice(0, 8);
    this.failures.set(channel.id, { attempts, traceId });
    this.sourceIssue(channel.id, `${channel.id}: ${reason} [trace ${traceId}]`);
    if (kind === 'inaccessible') this.inaccessible.add(channel.id);
    else this.inaccessible.delete(channel.id);
    const sweepAttempts = (this.sweepFailures.get(channel.id) ?? 0) + 1;
    this.sweepFailures.set(channel.id, sweepAttempts);
    const retryInMs =
      kind === 'transient' && sweepAttempts < retry.attempts
        ? archiveSourceRetryDelay(sweepAttempts, retry)
        : undefined;
    const fields = {
      guildId: this.options.guildId,
      channelId: channel.id,
      step,
      failure: kind,
      attempt: attempts,
      sweepAttempt: sweepAttempts,
      maxSweepAttempts: retry.attempts,
      traceId,
      err: error,
      ...(retryInMs === undefined ? {} : { retryInMs }),
    };
    if (retryInMs !== undefined)
      logger.warn(fields, 'Archive source failed; retrying from its checkpoint');
    else if (kind === 'capacity' || kind === 'inaccessible')
      logger.warn(fields, 'Archive source failed');
    else logger.error(fields, 'Archive source failed');
    if (retryInMs === undefined) hooks.failed?.(reason);
    return retryInMs;
  }

  /** The scan's result: open source issues join the others, duplicates dropped. */
  public finish(): HistoryResult {
    const sourceIssues = [...this.sourceIssues.values()].flatMap((issues) => [...issues]);
    return {
      ...this.result,
      issues: [...new Set([...this.result.issues, ...sourceIssues])],
      gaps: [...new Set(this.result.gaps)],
    };
  }
}
