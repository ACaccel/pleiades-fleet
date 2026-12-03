import { randomUUID } from 'node:crypto';
import {
  archiveJobCutoff,
  type ArchiveInboxEntry,
  type ArchivePeriodicRecord,
  type ArchivePeriodicRun,
  type ArchiveTerminalStatus,
} from '../../../core/archive/types';
import {
  ARCHIVE_DEFAULT_INTERVAL_MS,
  ARCHIVE_JOB_RECORDS_KEPT,
  ARCHIVE_LIMITS,
} from '../../../core/archive/limits';
import { archiveRetryDelay } from '../../../core/archive/schedule';
import { continuityFullChannelIds, continuityRescanFrom } from '../../../core/archive/continuity';
import { ProgressTracker } from '../flow/progress';
import type { GatewayContinuity } from './continuity';
import type { ArchiveInboxReducer } from './inbox-reducer';
import type { NotificationRecovery } from './notification-recovery';
import { periodicSummary, scannedPassResult, thrownPassResult } from './periodic-outcome';
import { archivePassHealth, type PeriodicPassResult } from './periodic-pass';
import type { ProgressPublisher } from './progress-publisher';
import { archiveGapReason, readCheckpoint } from './scan-contract';
import type { ScanRunner } from './scan-runner';
import {
  ArchiveScanInterruptedError,
  type ArchiveGuildState,
  type ArchiveWorkerContextFor,
} from './worker-context';

/** A run with blocking failures resumes at most this many times before it is closed. */
const PERIODIC_RUN_MAX_RESUMES = 3;

/** What a periodic pass needs from the worker's other collaborators. */
export interface PeriodicRunnerDependencies {
  readonly continuity: Pick<
    GatewayContinuity,
    'clearFullRequired' | 'flagGapSafely' | 'noGapSince' | 'settleCoverage'
  >;
  readonly inbox: Pick<ArchiveInboxReducer, 'drainInbox'>;
  readonly scanner: Pick<ScanRunner, 'scan'>;
  readonly progress: Pick<ProgressPublisher, 'close'>;
  readonly notifications: Pick<
    NotificationRecovery,
    'deliverScheduleNotice' | 'publishPeriodicSummary'
  >;
}

/**
 * Runs periodic passes: claims the schedule, plans or resumes the periodic run,
 * scans it incrementally or fully and records the outcome.
 */
export class PeriodicRunner {
  public constructor(
    private readonly ctx: ArchiveWorkerContextFor<'config' | 'logger'>,
    private readonly deps: PeriodicRunnerDependencies,
  ) {}

  private readonly recoveredSchedules = new Set<string>();

  public async scheduled(guildId: string, intervalMs: number): Promise<void> {
    const state = await this.ctx.initialize(guildId);
    const schedule = state.archive.schedule(intervalMs);
    if (!this.recoveredSchedules.has(guildId)) {
      await schedule.recover();
      this.recoveredSchedules.add(guildId);
    }
    // A notice whose delivery failed earlier is retried before the next pass.
    await this.deps.notifications.deliverScheduleNotice(guildId, schedule);
    // A not-ready guild still claims the pass, which ends skipped and counts as a failure.
    if (state.work.periodicBlocked()) return;
    const started = await schedule.start();
    if (started === null) return;
    let checkedAt = 0;
    let checking: Promise<boolean> | undefined;
    const shouldContinue = (): Promise<boolean> => {
      if (checking === undefined || Date.now() - checkedAt >= 1000) {
        checkedAt = Date.now();
        checking = schedule
          .read()
          .then((current) => current.enabled && current.pauseVersion === started.pauseVersion);
      }
      return checking;
    };
    const work = this.startPeriodic(state, guildId, shouldContinue);
    let pass: PeriodicPassResult | undefined;
    try {
      if (work !== undefined) pass = await work;
    } finally {
      // A control job may acquire the worker while the schedule claim is in flight.
      // Releasing an unused claim must preserve its due time for the next poll. A
      // pass that rejected outside its own error handling retries like a failure.
      await (
        work === undefined
          ? schedule.recover()
          : schedule.finish(
              started.revision,
              archiveRetryDelay(pass?.outcome ?? { kind: 'failed', consecutiveFailures: 1 }),
              archivePassHealth(pass),
            )
      ).catch((error: unknown) => {
        // Retry recovery on the next serialized pass if completion could not be saved.
        this.recoveredSchedules.delete(guildId);
        this.ctx.options.logger.error(
          { guildId, err: error },
          'Archive schedule completion failed',
        );
      });
    }
    if (work !== undefined) await this.deps.notifications.deliverScheduleNotice(guildId, schedule);
    // Posted after `finish`, so it shows the next due time.
    if (pass?.summary !== undefined)
      await this.deps.notifications.publishPeriodicSummary(guildId, schedule, pass.summary);
    if (pass !== undefined && 'error' in pass) throw pass.error;
  }

  public async run(guildId: string, shouldContinue?: () => Promise<boolean>): Promise<void> {
    const state = await this.ctx.initialize(guildId);
    const pass = await this.startPeriodic(state, guildId, shouldContinue);
    if (pass?.summary !== undefined)
      await this.deps.notifications.publishPeriodicSummary(
        guildId,
        state.archive.schedule(ARCHIVE_DEFAULT_INTERVAL_MS),
        pass.summary,
      );
    if (pass !== undefined && 'error' in pass) throw pass.error;
  }

  private startPeriodic(
    state: ArchiveGuildState,
    guildId: string,
    shouldContinue?: () => Promise<boolean>,
  ): Promise<PeriodicPassResult> | undefined {
    return state.work.startPeriodic(
      () => this.runPeriodic(state, guildId, shouldContinue),
      () => this.deps.progress.close(state),
    );
  }

  /**
   * One periodic pass: reduces the inbox, plans or resumes the run, publishes its
   * start, scans it and records the outcome. A thrown pass is recorded by `failRun`.
   */
  private async runPeriodic(
    state: ArchiveGuildState,
    guildId: string,
    shouldContinue?: () => Promise<boolean>,
  ): Promise<PeriodicPassResult> {
    if (!state.ready) return { outcome: { kind: 'skipped' } };
    let run: ArchivePeriodicRun | undefined;
    const passStartedAt = Date.now();
    try {
      // Events captured before the run is created, Gateway gaps above all, are
      // reduced first, so the run is planned with their effects.
      await this.deps.inbox.drainInbox(guildId);
      const planned = await this.planRun(state, guildId);
      run = planned.run;
      await this.startRun(state, guildId, run, passStartedAt, planned.deadLetters);
      return await this.scanRun(state, run, passStartedAt, shouldContinue);
    } catch (error) {
      return this.failRun(state, guildId, run, passStartedAt, error);
    }
  }

  /**
   * The run this pass scans: the unfinished run, resumed with its identity and
   * cutoff, or a new one. A new run rescans the sources of untraced dead letters
   * and of Gateway breaks fully, and replaces an exhausted run (see
   * `closeExhaustedRun`). `deadLetters` are traced to the run once it is durable.
   */
  private async planRun(
    state: ArchiveGuildState,
    guildId: string,
  ): Promise<{ run: ArchivePeriodicRun; deadLetters: string[] }> {
    const previous = await state.archive.periodicRuns.current();
    // The run boundary survives process restarts; channel checkpoints are useful
    // only when retries reuse their original identity and creation cutoff.
    const unfinished = previous !== null && previous.status !== 'complete' ? previous : undefined;
    const exhausted =
      unfinished !== undefined && (unfinished.blockedPasses ?? 0) > PERIODIC_RUN_MAX_RESUMES;
    if (unfinished !== undefined && !exhausted) return { run: unfinished, deadLetters: [] };
    let fullChannelIds: string[] = [];
    if (exhausted) {
      const closure = await this.closeExhaustedRun(state, unfinished);
      fullChannelIds = closure.fullChannelIds;
      if (closure.clearFullRequired) await this.deps.continuity.clearFullRequired(state);
    }
    // A dead-lettered live event may hide an older edit the overlap window misses.
    const untraced = await this.untracedDeadLetters(state);
    const unscoped = untraced.filter((entry) => !entry.channelId);
    if (unscoped.length > 0) {
      // A lost gap event or an event without a source has no channel to rescan.
      this.ctx.options.logger.warn(
        { guildId, eventIds: unscoped.map((entry) => entry.eventId) },
        'Archive dead letter without a source; full reconciliation required',
      );
      await this.deps.continuity.flagGapSafely(state);
    }
    fullChannelIds = [
      ...new Set([
        ...fullChannelIds,
        ...untraced.flatMap((entry) => (entry.channelId ? [entry.channelId] : [])),
        ...continuityFullChannelIds(state.continuity.breaks),
      ]),
    ];
    const rescanFrom = continuityRescanFrom(state.continuity.breaks);
    const coverageFrom = state.continuity.fullRequired
      ? undefined
      : await this.coverageFrom(state, previous, rescanFrom);
    const run: ArchivePeriodicRun = {
      _id: 'current',
      runId: `periodic:${randomUUID()}`,
      cutoff: Date.now(),
      full: state.continuity.fullRequired,
      status: 'running',
      blockedPasses: 0,
      consecutiveFailures: unfinished?.consecutiveFailures ?? 0,
      origin: {
        bootId: this.ctx.bootId,
        gapVersion: state.continuity.gapVersion,
        breakIndex: state.continuity.breakIndex,
      },
      ...(state.continuity.fullRequired || fullChannelIds.length === 0 ? {} : { fullChannelIds }),
      ...(state.continuity.fullRequired || rescanFrom === undefined ? {} : { rescanFrom }),
      ...(coverageFrom === undefined ? {} : { coverageFrom }),
    };
    return { run, deadLetters: untraced.map((entry) => entry.eventId) };
  }

  /** Marks the run running with fresh progress and announces it on the schedule panel. */
  private async startRun(
    state: ArchiveGuildState,
    guildId: string,
    run: ArchivePeriodicRun,
    passStartedAt: number,
    deadLetters: readonly string[],
  ): Promise<void> {
    const initialProgress = new ProgressTracker({
      cutoff: new Date(run.cutoff),
      startedAt: run.cutoff,
      work: 'periodic',
      scanId: run.runId,
    }).snapshot();
    await state.archive.periodicRuns.replace({
      ...run,
      status: 'running',
      progress: initialProgress,
      passStartedAt,
    });
    await this.deps.notifications.publishPeriodicSummary(
      guildId,
      state.archive.schedule(ARCHIVE_DEFAULT_INTERVAL_MS),
      {
        ...periodicSummary(run, 'running', passStartedAt, 0, undefined),
        progress: initialProgress,
      },
    );
    // Traced only once the run that rescans their sources is durable.
    if (deadLetters.length > 0)
      await state.repos.inbox.traceDeadLetters([...deadLetters], run.runId);
  }

  /**
   * Scans the run and records its result. A partial scan that was not interrupted
   * counts toward the resume cap; only a scan that reached its end resets the
   * failure backoff, and a complete one settles Gateway coverage.
   */
  private async scanRun(
    state: ArchiveGuildState,
    run: ArchivePeriodicRun,
    passStartedAt: number,
    shouldContinue?: () => Promise<boolean>,
  ): Promise<PeriodicPassResult> {
    const { interruption, ...result } = await this.deps.scanner.scan(state, {
      runId: run.runId,
      cutoff: run.cutoff,
      mode: {
        kind: 'periodic',
        full: run.full,
        coverage: run,
        ...(shouldContinue === undefined ? {} : { shouldContinue }),
      },
    });
    const blocked = result.status === 'partial' && interruption === undefined;
    await state.archive.periodicRuns.update(run.runId, {
      status: result.status,
      result,
      progress: state.progress?.snapshot(),
      blockedPasses: (run.blockedPasses ?? 0) + (blocked ? 1 : 0),
      consecutiveFailures: interruption === undefined ? 0 : (run.consecutiveFailures ?? 0),
    });
    await this.deps.progress.close(state, true);
    await this.recordPass(state, run, passStartedAt, {
      status: result.status === 'complete' ? 'complete' : blocked ? 'partial' : 'cancelled',
      counts: { ...result.counts },
      gaps: [...result.gaps],
      issueCount: result.issues.length,
    });
    if (result.status === 'complete') await this.deps.continuity.settleCoverage(state, run);
    return scannedPassResult(run, result, blocked, passStartedAt);
  }

  /**
   * Records a pass that threw. Interruptions (a stop, pause or preemption) keep the
   * failure count; other failures raise it. Thrown passes never count toward the
   * resume cap; they back off instead.
   */
  private async failRun(
    state: ArchiveGuildState,
    guildId: string,
    run: ArchivePeriodicRun | undefined,
    passStartedAt: number,
    error: unknown,
  ): Promise<PeriodicPassResult> {
    const interrupted =
      error instanceof ArchiveScanInterruptedError ||
      state.signal.signal.aborted ||
      state.work.periodicPreempted();
    const consecutiveFailures = (run?.consecutiveFailures ?? 0) + (interrupted ? 0 : 1);
    if (run !== undefined) {
      state.progress?.gap({ reason: archiveGapReason(String(error)) });
      state.progress?.finish('partial');
      await state.archive.periodicRuns
        .update(run.runId, {
          status: 'partial',
          result: { issues: [String(error)] },
          progress: state.progress?.snapshot(),
          consecutiveFailures,
        })
        .catch((saveError: unknown) => {
          this.ctx.options.logger.warn(
            { guildId, err: saveError },
            'Archive periodic failure could not be recorded',
          );
        });
      await this.deps.progress.close(state, true);
      await this.recordPass(state, run, passStartedAt, {
        status: interrupted ? 'cancelled' : 'failed',
        issueCount: 1,
      });
    }
    return thrownPassResult(run, error, interrupted, consecutiveFailures, passStartedAt);
  }

  /**
   * A finished pass becomes one record for `/archive status`; older finished records
   * are pruned. Record keeping never fails the pass.
   */
  private async recordPass(
    state: ArchiveGuildState,
    run: ArchivePeriodicRun,
    startedAt: number,
    outcome: { status: ArchiveTerminalStatus } & Omit<ArchivePeriodicRecord['result'], 'cutoff'>,
  ): Promise<void> {
    const guildId = String(state.conn.guildId);
    const requestId = randomUUID();
    try {
      await state.repos.jobs.insertJobRecord({
        jobId: `${guildId}:periodic:${requestId}`,
        requestId,
        guildId,
        command: 'periodic',
        options: { cutoff: run.cutoff, full: run.full },
        runId: run.runId,
        status: outcome.status,
        result: {
          cutoff: run.cutoff,
          issueCount: outcome.issueCount,
          ...(outcome.counts === undefined ? {} : { counts: outcome.counts }),
          ...(outcome.gaps === undefined ? {} : { gaps: outcome.gaps }),
        },
        cancelRequested: false,
        createdAt: startedAt,
        startedAt,
        finishedAt: Date.now(),
      });
      await state.repos.jobs.pruneJobRecords(ARCHIVE_JOB_RECORDS_KEPT);
    } catch (error) {
      this.ctx.options.logger.warn({ guildId, err: error }, 'Archive pass record not saved');
    }
  }

  /**
   * The time after which a new incremental run rereads every message: the later of
   * the previous complete run's and the newest complete full backup's cutoffs, or
   * `rescanFrom` when earlier, minus the overlap window. A closed run passes on its
   * own bound, since its unfinished sources still start there. `undefined` when
   * nothing was covered before. Lookup failures only drop the bound from the summary.
   */
  private async coverageFrom(
    state: ArchiveGuildState,
    previous: ArchivePeriodicRun | null,
    rescanFrom: number | undefined,
  ): Promise<number | undefined> {
    const backup = await state.archive.control.latestFullBackup().catch((error: unknown) => {
      this.ctx.options.logger.warn(
        { guildId: String(state.conn.guildId), err: error },
        'Archive full backup lookup failed; pass summary omits its range start',
      );
      return undefined;
    });
    const overlapMs = this.ctx.options.config.overlap_minutes * 60_000;
    const covered = Math.max(
      previous?.status === 'complete' ? previous.cutoff : -Infinity,
      previous !== null && previous.status !== 'complete' && previous.coverageFrom !== undefined
        ? previous.coverageFrom + overlapMs
        : -Infinity,
      backup?.status === 'complete' ? (archiveJobCutoff(backup) ?? -Infinity) : -Infinity,
    );
    if (!Number.isFinite(covered)) return undefined;
    return Math.min(covered, rescanFrom ?? covered) - overlapMs;
  }

  /** Dead letters not yet reported by a periodic run. */
  private async untracedDeadLetters(
    state: ArchiveGuildState,
  ): Promise<Pick<ArchiveInboxEntry, 'eventId' | 'channelId'>[]> {
    return state.repos.inbox.untracedDeadLetters(ARCHIVE_LIMITS.batchDocuments);
  }

  /**
   * Plans the replacement for a run whose blocking failures outlasted its resumes.
   * Its cutoff is abandoned; the next run retries only the sources it left
   * unfinished (fully, when it was a full reconciliation) and scans the rest
   * incrementally from their completed watermarks. The caller applies
   * `clearFullRequired`: completed sources already reconciled through the closed
   * cutoff unless sources stayed unknown or a Gateway gap occurred since it began.
   * Restart downtime is covered separately by the new run's `rescanFrom`.
   */
  private async closeExhaustedRun(
    state: ArchiveGuildState,
    closed: ArchivePeriodicRun,
  ): Promise<{ fullChannelIds: string[]; clearFullRequired: boolean }> {
    const open = (await state.repos.channels.listChannels()).filter((channel) => {
      const checkpoint = readCheckpoint(channel, 'periodic');
      return (
        (channel.access === 'readable' || channel.access === 'unknown') &&
        !channel.channelId.startsWith('guild:') &&
        !(checkpoint?.runId === closed.runId && checkpoint.complete)
      );
    });
    const unfinished = open.map((channel) => channel.channelId);
    const fullChannelIds = closed.full
      ? unfinished
      : unfinished.filter((channelId) => closed.fullChannelIds?.includes(channelId) === true);
    const clearFullRequired =
      closed.full &&
      !open.some((channel) => channel.access === 'unknown') &&
      this.deps.continuity.noGapSince(state, closed);
    this.ctx.options.logger.warn(
      {
        guildId: String(state.conn.guildId),
        runId: closed.runId,
        blockedPasses: closed.blockedPasses,
        unfinished: unfinished.length,
      },
      'Archive periodic run closed after repeated blocking failures',
    );
    return { fullChannelIds, clearFullRequired };
  }
}
