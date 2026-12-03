import { describe, expect, it, vi } from 'vitest';

import type { ArchiveFullBackupJob } from '../../../src/core/archive/types';
import { ARCHIVE_PROCESS_ID } from '../../../src/infra/archive/owner';
import { ArchiveJobStoppedError } from '../../../src/plugins/message-backup/runtime/job-cancellation';
import {
  JobRunner,
  type JobRunnerDependencies,
} from '../../../src/plugins/message-backup/runtime/job-runner';
import { ArchiveWorkSlot } from '../../../src/plugins/message-backup/runtime/work-slot';
import { spyLogger } from '../../fixtures/runtime';

const CUTOFF = 1_700_000_000_000;
const RELEASED = ['activeSlot', 'claimToken', 'leaseUntil'];

const jobOf = (overrides: Partial<ArchiveFullBackupJob> = {}): ArchiveFullBackupJob =>
  ({
    jobId: 'job-1',
    command: 'full-backup',
    runId: 'run-1',
    options: { cutoff: CUTOFF },
    status: 'running',
    startedAt: 1,
    ...overrides,
  }) as ArchiveFullBackupJob;

interface Setup {
  readonly job?: ArchiveFullBackupJob | undefined;
  readonly ready?: boolean;
  readonly inboxLoopRunning?: boolean;
  readonly scan?: () => Promise<unknown>;
  readonly updateJob?: (...args: unknown[]) => Promise<void>;
  readonly stopRequested?: boolean;
  readonly queuedBackup?: boolean;
}

const setup = (options: Setup = {}) => {
  const logger = spyLogger();
  const calls: string[] = [];
  const saved = jobOf({ status: 'complete' });
  const jobs = {
    hasQueuedBackup: vi.fn(async () => options.queuedBackup ?? false),
    claimJob: vi.fn(async () => ('job' in options ? options.job : jobOf())),
    updateJob: vi.fn(options.updateJob ?? (async () => undefined)),
    getJob: vi.fn(async () => ({ ...saved, cancelRequested: options.stopRequested === true })),
    saveJobProgress: vi.fn(async () => true),
    pruneJobRecords: vi.fn(async () => 0),
  };
  const state = {
    ready: options.ready ?? true,
    repos: { jobs },
    work: new ArchiveWorkSlot(),
    writer: { drain: vi.fn(async () => undefined) },
    inbox: { run: options.inboxLoopRunning === true ? Promise.resolve() : undefined },
    continuity: { gapVersion: 3, breakIndex: 1 },
    signal: new AbortController(),
    progress: undefined as unknown,
  };
  const ctx = {
    stopped: false,
    bootId: 'boot-1',
    initialize: vi.fn(async () => state),
    options: { logger, terminalRetryBaseMs: 1 },
  };
  const deps = {
    continuity: { settleCoverage: vi.fn(async () => undefined) },
    inbox: {
      drainInbox: vi.fn(async () => 0),
      drainInboxSafely: vi.fn(async () => undefined),
    },
    reactions: { sweepGarbage: vi.fn(async () => undefined) },
    scanner: {
      scan: vi.fn(
        options.scan ??
          (async () => ({
            status: 'complete',
            counts: { scanned: 5 },
            gaps: ['known-gap'],
            issues: [],
          })),
      ),
    },
    progress: { close: vi.fn(async () => undefined) },
    notifications: {
      publishBackupResult: vi.fn(async () => undefined),
      retryBackupResults: vi.fn(async () => undefined),
    },
  };
  const runner = new JobRunner(ctx as never, deps as never as JobRunnerDependencies);
  return { runner, ctx, state, jobs, deps, logger, calls };
};

const finalPatch = (jobs: ReturnType<typeof setup>['jobs']) => {
  const call = jobs.updateJob.mock.calls.at(-1)!;
  return { patch: call[1] as Record<string, any>, token: call[2], released: call[3] };
};

describe('JobRunner idle polls', () => {
  it('does nothing once the worker is stopped', async () => {
    const { runner, ctx, jobs } = setup();
    ctx.stopped = true;
    await runner.poll('guild-1');
    expect(ctx.initialize).not.toHaveBeenCalled();
    expect(jobs.claimJob).not.toHaveBeenCalled();
  });

  it('drains the inbox and sweeps reaction garbage when no backup is queued', async () => {
    const { runner, jobs, deps, state } = setup({ job: undefined });
    await runner.poll('guild-1');
    expect(jobs.claimJob).toHaveBeenCalledWith(ARCHIVE_PROCESS_ID, expect.any(Number), 60_000);
    expect(deps.inbox.drainInbox).toHaveBeenCalledExactlyOnceWith('guild-1');
    expect(deps.reactions.sweepGarbage).toHaveBeenCalledExactlyOnceWith(state);
    expect(deps.scanner.scan).not.toHaveBeenCalled();
  });

  it('leaves the inbox to the guild loop when one is running', async () => {
    const { runner, deps } = setup({ job: undefined, inboxLoopRunning: true });
    await runner.poll('guild-1');
    expect(deps.inbox.drainInbox).not.toHaveBeenCalled();
    expect(deps.reactions.sweepGarbage).toHaveBeenCalledOnce();
  });

  it('keeps going when retrying earlier backup notices fails', async () => {
    const { runner, deps, logger } = setup({ job: undefined });
    const failure = new Error('discord down');
    deps.notifications.retryBackupResults.mockRejectedValueOnce(failure);
    await runner.poll('guild-1');
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', err: failure },
      'Archive notification retry deferred',
    );
    expect(deps.reactions.sweepGarbage).toHaveBeenCalledOnce();
  });
});

describe('JobRunner full backups', () => {
  it('records continuity, finishes a complete backup and publishes its result', async () => {
    const { runner, jobs, deps, state } = setup();
    await runner.poll('guild-1');

    expect(deps.inbox.drainInboxSafely).toHaveBeenCalledWith(state);
    expect(deps.scanner.scan).toHaveBeenCalledWith(state, {
      runId: 'run-1',
      cutoff: CUTOFF,
      mode: { kind: 'full-backup', jobId: 'job-1' },
    });
    // The first start pins the continuity the backup was planned against.
    expect(jobs.updateJob.mock.calls[0]).toEqual([
      'job-1',
      { origin: { bootId: 'boot-1', gapVersion: 3, breakIndex: 1 } },
      ARCHIVE_PROCESS_ID,
    ]);
    expect(deps.continuity.settleCoverage).toHaveBeenCalledWith(state, {
      full: true,
      origin: { bootId: 'boot-1', gapVersion: 3, breakIndex: 1 },
    });
    const { patch, token, released } = finalPatch(jobs);
    expect(token).toBe(ARCHIVE_PROCESS_ID);
    expect(released).toEqual(RELEASED);
    expect(patch).toMatchObject({
      status: 'complete',
      result: { cutoff: CUTOFF, status: 'complete', counts: { scanned: 5 }, gaps: ['known-gap'] },
    });
    expect(patch.result).not.toHaveProperty('reason');
    expect(deps.progress.close).toHaveBeenCalledWith(state);
    expect(jobs.pruneJobRecords).toHaveBeenCalledOnce();
    expect(deps.notifications.publishBackupResult).toHaveBeenCalledWith(
      'guild-1',
      state,
      expect.objectContaining({ jobId: 'job-1' }),
    );
  });

  it('keeps the continuity a resumed backup already has', async () => {
    const origin = { bootId: 'old-boot', gapVersion: 1, breakIndex: 0 };
    const { runner, jobs, deps } = setup({ job: jobOf({ origin, resumedAt: 5 }) });
    await runner.poll('guild-1');
    expect(jobs.updateJob).toHaveBeenCalledTimes(1);
    expect(deps.continuity.settleCoverage).toHaveBeenCalledWith(expect.anything(), {
      full: true,
      origin,
    });
  });

  it('ends partial with the reason of the first blocking issue', async () => {
    const { runner, jobs, deps } = setup({
      scan: async () => ({
        status: 'partial',
        counts: {},
        gaps: [],
        issues: ['Missing Access to channel'],
      }),
    });
    await runner.poll('guild-1');
    expect(finalPatch(jobs).patch).toMatchObject({
      status: 'partial',
      result: { status: 'partial', issues: ['Missing Access to channel'], reason: 'permission' },
    });
    expect(deps.continuity.settleCoverage).not.toHaveBeenCalled();
  });

  it('ends partial with the interruption as its reason, or cancelled when stopped', async () => {
    const storage = setup({
      scan: async () => ({
        status: 'partial',
        counts: {},
        gaps: [],
        issues: [],
        interruption: 'storage budget reached',
      }),
    });
    await storage.runner.poll('guild-1');
    expect(finalPatch(storage.jobs).patch.result).toMatchObject({
      status: 'partial',
      reason: 'capacity',
    });
    const stopped = setup({
      scan: async () => ({
        status: 'partial',
        counts: {},
        gaps: [],
        issues: [],
        interruption: 'cancelled',
      }),
    });
    await stopped.runner.poll('guild-1');
    const { patch } = finalPatch(stopped.jobs);
    expect(patch.status).toBe('cancelled');
    expect(patch.result).not.toHaveProperty('reason');
  });

  it('ends partial without scanning while the guild needs structural maintenance', async () => {
    const { runner, jobs, deps, logger } = setup({ ready: false });
    await runner.poll('guild-1');
    expect(deps.scanner.scan).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1' },
      'Archive full backup needs maintenance',
    );
    expect(finalPatch(jobs).patch).toMatchObject({
      status: 'partial',
      result: { issues: ['structural-maintenance-required'], reason: 'other' },
    });
  });

  it('fails a job that has no fixed cutoff or run', async () => {
    const { runner, jobs, logger } = setup({ job: jobOf({ runId: undefined }) });
    await runner.poll('guild-1');
    expect(finalPatch(jobs).patch).toMatchObject({
      status: 'failed',
      result: { status: 'failed', issues: ['TypeError: Full backup has no fixed cutoff'] },
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: 'guild-1', jobId: 'job-1' }),
      'Archive full backup failed',
    );
  });

  it('fails a backup whose scan throws and names the reason', async () => {
    const { runner, jobs } = setup({
      scan: async () => {
        throw new Error('403 Forbidden');
      },
    });
    await runner.poll('guild-1');
    expect(finalPatch(jobs).patch).toMatchObject({
      status: 'failed',
      result: { reason: 'permission', issues: ['Error: 403 Forbidden'] },
    });
  });

  it.each([
    ['an explicit stop', { scan: async () => Promise.reject(new ArchiveJobStoppedError()) }],
    [
      'a stop request recorded on the job',
      { scan: async () => Promise.reject(new Error('interrupted')), stopRequested: true },
    ],
  ])('ends cancelled without an error log after %s', async (_name, options) => {
    const { runner, jobs, logger } = setup(options);
    await runner.poll('guild-1');
    const { patch } = finalPatch(jobs);
    expect(patch.status).toBe('cancelled');
    expect(patch.result).not.toHaveProperty('reason');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('treats a failed stop lookup as no stop request', async () => {
    const { runner, jobs, logger } = setup({
      scan: async () => Promise.reject(new Error('boom')),
    });
    jobs.getJob.mockRejectedValueOnce(new Error('db down'));
    await runner.poll('guild-1');
    expect(finalPatch(jobs).patch.status).toBe('failed');
    expect(logger.error).toHaveBeenCalledOnce();
  });
});

describe('JobRunner shutdown', () => {
  it('keeps a running backup running and saves its latest progress', async () => {
    const { runner, ctx, jobs, deps } = setup({
      scan: async () => {
        ctx.stopped = true;
        return { status: 'complete', counts: {}, gaps: [], issues: [] };
      },
    });
    await runner.poll('guild-1');
    expect(deps.continuity.settleCoverage).not.toHaveBeenCalled();
    expect(jobs.updateJob).toHaveBeenCalledTimes(1);
    expect(jobs.saveJobProgress).toHaveBeenCalledWith(
      'job-1',
      ARCHIVE_PROCESS_ID,
      expect.objectContaining({ work: 'full-backup', jobId: 'job-1' }),
    );
    expect(jobs.pruneJobRecords).not.toHaveBeenCalled();
  });

  it('does not write a failure that shutdown caused', async () => {
    const { runner, state, jobs } = setup({
      scan: async () => {
        state.signal.abort();
        throw new Error('aborted');
      },
    });
    await runner.poll('guild-1');
    expect(jobs.updateJob).toHaveBeenCalledTimes(1);
    expect(jobs.saveJobProgress).toHaveBeenCalledOnce();
  });

  it('logs progress that could not be saved at shutdown', async () => {
    const { runner, ctx, jobs, logger } = setup({
      scan: async () => {
        ctx.stopped = true;
        return { status: 'complete', counts: {}, gaps: [], issues: [] };
      },
    });
    const failure = new Error('db down');
    jobs.saveJobProgress.mockRejectedValue(failure);
    await runner.poll('guild-1');
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1', err: failure },
      'Archive full backup progress not saved',
    );
  });

  it('keeps a backup waiting for maintenance running when shutdown arrives', async () => {
    const { runner, ctx, jobs, deps, logger } = setup({ ready: false });
    jobs.claimJob.mockImplementation(async () => {
      ctx.stopped = true;
      return jobOf();
    });
    await runner.poll('guild-1');
    expect(deps.scanner.scan).not.toHaveBeenCalled();
    expect(jobs.updateJob).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      'Archive full backup needs maintenance',
    );
  });

  it('has no progress to save when shutdown arrives before the backup could start', async () => {
    const { runner, ctx, jobs, deps } = setup({ job: jobOf({ runId: undefined }) });
    jobs.claimJob.mockImplementation(async () => {
      ctx.stopped = true;
      return jobOf({ runId: undefined });
    });
    await runner.poll('guild-1');
    expect(deps.scanner.scan).not.toHaveBeenCalled();
    expect(jobs.saveJobProgress).not.toHaveBeenCalled();
    expect(jobs.updateJob).not.toHaveBeenCalled();
  });
});

describe('JobRunner result publication', () => {
  it('retries reading the saved result before publishing it', async () => {
    const { runner, jobs, deps } = setup();
    const failure = new Error('db blip');
    jobs.getJob.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
    await runner.poll('guild-1');
    expect(jobs.getJob).toHaveBeenCalledTimes(3);
    expect(deps.notifications.publishBackupResult).toHaveBeenCalledExactlyOnceWith(
      'guild-1',
      expect.anything(),
      expect.objectContaining({ jobId: 'job-1', status: 'complete' }),
    );
  });

  it('defers the panel update to the next poll after the read attempts run out', async () => {
    const { runner, jobs, deps, logger } = setup();
    const failure = new Error('db down');
    jobs.getJob.mockRejectedValue(failure);
    await expect(runner.poll('guild-1')).resolves.toBeUndefined();
    expect(jobs.getJob).toHaveBeenCalledTimes(3);
    expect(deps.notifications.publishBackupResult).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1', attempts: 3, err: failure },
      'Archive job result not read; panel update deferred',
    );
  });

  it('stops reading the result when the worker shuts down', async () => {
    const { runner, ctx, jobs, deps } = setup();
    jobs.getJob.mockImplementation(async () => {
      ctx.stopped = true;
      throw new Error('db down');
    });
    await runner.poll('guild-1');
    expect(jobs.getJob).toHaveBeenCalledOnce();
    expect(deps.notifications.publishBackupResult).not.toHaveBeenCalled();
  });
});

describe('JobRunner terminal write retries', () => {
  it('retries a failed terminal write and then completes the backup', async () => {
    let failures = 2;
    const { runner, jobs, deps } = setup({
      job: jobOf({ origin: { bootId: 'b', gapVersion: 0, breakIndex: 0 } }),
      updateJob: async () => {
        if (failures-- > 0) throw new Error('write conflict');
      },
    });
    await runner.poll('guild-1');
    expect(jobs.updateJob).toHaveBeenCalledTimes(3);
    expect(deps.notifications.publishBackupResult).toHaveBeenCalledOnce();
  });

  it('keeps an unsaved terminal state and retries it before any new work', async () => {
    let failing = true;
    const { runner, jobs, deps, state, logger } = setup({
      job: jobOf({ origin: { bootId: 'b', gapVersion: 0, breakIndex: 0 } }),
      updateJob: async () => {
        if (failing) throw new Error('db down');
      },
    });
    await runner.poll('guild-1');
    expect(jobs.updateJob).toHaveBeenCalledTimes(5);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'job-1', attempts: 5 }),
      'Archive job result could not be saved',
    );
    const pending = state.work.pendingFinish!;
    expect(pending).toMatchObject({ jobId: 'job-1', attempts: 5 });
    expect(deps.notifications.publishBackupResult).not.toHaveBeenCalled();

    // Before the retry time the blocked poll neither retries nor claims a job.
    jobs.claimJob.mockClear();
    jobs.updateJob.mockClear();
    await runner.poll('guild-1');
    expect(jobs.updateJob).not.toHaveBeenCalled();
    expect(jobs.claimJob).not.toHaveBeenCalled();

    // A still failing retry is counted and logged.
    pending.retryAt = 0;
    await runner.poll('guild-1');
    expect(jobs.updateJob).toHaveBeenCalledTimes(1);
    expect(state.work.pendingFinish?.attempts).toBe(6);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'job-1', attempts: 6 }),
      'Archive job result still not saved',
    );
    expect(jobs.claimJob).not.toHaveBeenCalled();

    // Once the write succeeds the result is published and new work resumes.
    failing = false;
    state.work.pendingFinish!.retryAt = 0;
    jobs.claimJob.mockResolvedValue(undefined as never);
    await runner.poll('guild-1');
    expect(state.work.pendingFinish).toBeUndefined();
    expect(deps.notifications.publishBackupResult).toHaveBeenCalledOnce();
    expect(jobs.claimJob).toHaveBeenCalledOnce();
  });

  it('gives up retrying immediately when shutdown arrives', async () => {
    const { runner, ctx, jobs, state } = setup({
      job: jobOf({ origin: { bootId: 'b', gapVersion: 0, breakIndex: 0 } }),
      scan: async () => ({ status: 'complete', counts: {}, gaps: [], issues: [] }),
      updateJob: async () => {
        ctx.stopped = true;
        throw new Error('db down');
      },
    });
    await runner.poll('guild-1');
    // Shutdown is not an outcome: nothing is held back for a retry.
    expect(state.work.pendingFinish).toBeUndefined();
    expect(jobs.updateJob).toHaveBeenCalledTimes(1);
  });

  it('ends a retry wait early when the worker shuts down', async () => {
    const { runner, ctx, state, jobs } = setup({
      job: jobOf({ origin: { bootId: 'b', gapVersion: 0, breakIndex: 0 } }),
      updateJob: async () => {
        throw new Error('db down');
      },
    });
    ctx.options.terminalRetryBaseMs = 60_000;
    const polling = runner.poll('guild-1');
    await vi.waitFor(() => expect(jobs.updateJob).toHaveBeenCalledTimes(1));
    state.signal.abort();
    await polling;
    // The long wait was cut short; the next attempt saw the shutdown and kept nothing back.
    expect(jobs.updateJob).toHaveBeenCalledTimes(2);
    expect(state.work.pendingFinish).toBeUndefined();
  });
});

describe('JobRunner and a running periodic pass', () => {
  const startPass = (state: ReturnType<typeof setup>['state']) => {
    let release!: () => void;
    const pass = state.work.startPeriodic(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      async () => undefined,
    )!;
    return { pass, release: () => release() };
  };

  it('leaves the pass alone when no backup is queued', async () => {
    const { runner, state, jobs } = setup({ queuedBackup: false });
    const { pass, release } = startPass(state);
    await runner.poll('guild-1');
    expect(state.work.periodicPreempted()).toBe(false);
    expect(jobs.claimJob).not.toHaveBeenCalled();
    release();
    await pass;
  });

  it('preempts the pass for a queued backup, waits for it and drains pending writes first', async () => {
    const { runner, state, jobs, deps } = setup({ queuedBackup: true });
    const { pass, release } = startPass(state);
    const polling = runner.poll('guild-1');
    await vi.waitFor(() => expect(state.work.periodicPreempted()).toBe(true));
    expect(jobs.claimJob).not.toHaveBeenCalled();
    release();
    await pass;
    await polling;
    expect(state.writer.drain).toHaveBeenCalledOnce();
    expect(deps.scanner.scan).toHaveBeenCalledOnce();
  });
});
