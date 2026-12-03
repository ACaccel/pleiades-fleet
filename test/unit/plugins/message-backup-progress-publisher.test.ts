import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ARCHIVE_PROGRESS_INTERVAL_MS } from '../../../src/core/archive/limits';
import { ARCHIVE_PROCESS_ID } from '../../../src/infra/archive/owner';
import { ProgressTracker } from '../../../src/plugins/message-backup/flow/progress';
import { ProgressPublisher } from '../../../src/plugins/message-backup/runtime/progress-publisher';
import { spyLogger } from '../../fixtures/runtime';

const NOW = 1_800_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

interface Setup {
  readonly scanId?: string;
  readonly noProgress?: boolean;
  readonly stopped?: boolean;
}

const setup = (options: Setup = {}) => {
  const logger = spyLogger();
  const progress = new ProgressTracker({
    cutoff: new Date(NOW),
    startedAt: NOW,
    work: options.scanId === undefined ? 'full-backup' : 'periodic',
    ...(options.scanId === undefined ? { jobId: 'job-1' } : { scanId: options.scanId }),
    runId: 'run-1',
  });
  const jobs = {
    saveJobProgress: vi.fn(async (..._args: unknown[]) => true),
    getJob: vi.fn(
      async (..._args: unknown[]): Promise<{ cancelRequested?: boolean } | undefined> => ({}),
    ),
  };
  const state = {
    progress: options.noProgress ? undefined : progress,
    publication: {} as {
      notifications?: {
        update: (...args: unknown[]) => Promise<void>;
        stop: () => Promise<void>;
        drain: () => Promise<void>;
      };
      heartbeat?: ReturnType<typeof setInterval>;
      heartbeatWork?: Promise<void>;
      scope?: { generation: string; jobId?: string; scanId?: string };
      route?: string;
    },
    repos: {
      jobs,
      inbox: {
        openInbox: vi.fn(async (): Promise<{ pending: number; oldestObservedAt?: number }> => ({
          pending: 3,
          oldestObservedAt: NOW - 4000,
        })),
      },
    },
    archive: { periodicRuns: { update: vi.fn(async (..._args: unknown[]) => undefined) } },
    notifier: { publish: vi.fn(async (..._args: unknown[]) => undefined) },
    signal: new AbortController(),
  };
  const ctx = {
    stopped: options.stopped ?? false,
    durations: { inboxOldestAgeMs: 0 },
    scheduler: {
      run: vi.fn(async (_key: string, _lane: string, work: () => Promise<unknown>) => work()),
    },
    options: { logger, config: {} },
  };
  const notifications = {
    publishPeriodicProgress: vi.fn(async (..._args: unknown[]) => undefined),
  };
  const publisher = new ProgressPublisher(ctx as never, notifications as never);
  return { publisher, ctx, state, rawState: state as never, jobs, notifications, logger, progress };
};

describe('ProgressPublisher.notify', () => {
  it('does nothing without a running scan or once the worker stopped', async () => {
    const idle = setup({ noProgress: true });
    await idle.publisher.notify('guild-1', idle.rawState, 'job-1');
    expect(idle.state.publication.notifications).toBeUndefined();
    const stopped = setup({ stopped: true });
    await stopped.publisher.notify('guild-1', stopped.rawState, 'job-1');
    expect(stopped.state.publication.notifications).toBeUndefined();
  });

  it('saves a full backup snapshot with a renewed lease and shows it on the panel', async () => {
    const { publisher, rawState, state, jobs, ctx } = setup();
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.saveJobProgress).toHaveBeenCalledWith(
      'job-1',
      ARCHIVE_PROCESS_ID,
      expect.objectContaining({ work: 'full-backup', jobId: 'job-1' }),
      NOW + 60000,
    );
    expect(ctx.scheduler.run.mock.calls[0]![0]).toBe('notify:guild-1:job-1');
    expect(state.notifier.publish).toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({ jobId: 'job-1' }),
    );
    expect(state.publication.route).toBe('running:discovery:discovery');
    await publisher.close(rawState);
  });

  it('does not show a snapshot the job refused to save', async () => {
    const { publisher, rawState, state, jobs } = setup();
    jobs.saveJobProgress.mockResolvedValue(false);
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.saveJobProgress).toHaveBeenCalledOnce();
    expect(state.notifier.publish).not.toHaveBeenCalled();
    await publisher.close(rawState);
  });

  it('saves a periodic pass snapshot on its run and shows it through the notification service', async () => {
    const { publisher, rawState, state, notifications, ctx } = setup({ scanId: 'scan-1' });
    await publisher.notify('guild-1', rawState);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.archive.periodicRuns.update).toHaveBeenCalledWith('scan-1', {
      progress: expect.objectContaining({ scanId: 'scan-1' }),
    });
    expect(notifications.publishPeriodicProgress).toHaveBeenCalledWith(
      'guild-1',
      state,
      expect.objectContaining({ scanId: 'scan-1' }),
    );
    expect(ctx.scheduler.run.mock.calls[0]![0]).toBe('notify:guild-1:scan-1');
    await publisher.close(rawState);
  });

  it('saves and shows nothing for a scan that is neither a job nor a periodic pass', async () => {
    const { publisher, rawState, state, jobs, notifications } = setup();
    // A snapshot without a scan id and a notify call without a job id has nowhere to go.
    await publisher.notify('guild-1', rawState);
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.saveJobProgress).not.toHaveBeenCalled();
    expect(state.archive.periodicRuns.update).not.toHaveBeenCalled();
    expect(notifications.publishPeriodicProgress).not.toHaveBeenCalled();
    await publisher.close(rawState);
  });

  it('logs a failed publication and retries it later instead of failing the scan', async () => {
    const { publisher, rawState, jobs, logger } = setup();
    const failure = new Error('db down');
    jobs.saveJobProgress.mockRejectedValueOnce(failure);
    await expect(publisher.notify('guild-1', rawState, 'job-1')).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1', scanId: undefined, err: failure },
      'Archive progress publication deferred',
    );
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(jobs.saveJobProgress).toHaveBeenCalledTimes(2);
    await publisher.close(rawState);
  });

  it('sends a later snapshot at once only when the phase changed', async () => {
    const { publisher, rawState, jobs, progress } = setup();
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.saveJobProgress).toHaveBeenCalledTimes(1);
    progress.setPhase('history');
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.saveJobProgress).toHaveBeenCalledTimes(2);
    await publisher.close(rawState);
  });

  it('drops a snapshot whose scan was replaced while it was being sent', async () => {
    const { publisher, rawState, state, jobs } = setup();
    jobs.saveJobProgress.mockImplementation(async () => {
      state.publication.scope = { generation: 'newer', jobId: 'job-2' };
      return true;
    });
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(state.notifier.publish).not.toHaveBeenCalled();
    await publisher.close(rawState);
  });
});

describe('ProgressPublisher heartbeat', () => {
  it('republishes every interval and reports the live inbox backlog', async () => {
    const { publisher, rawState, state, ctx, progress } = setup();
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(progress.snapshot().live).toEqual({
      pending: 3,
      oldestAgeMs: ARCHIVE_PROGRESS_INTERVAL_MS + 4000,
      windowMs: ARCHIVE_PROGRESS_INTERVAL_MS,
    });
    expect(ctx.durations.inboxOldestAgeMs).toBe(ARCHIVE_PROGRESS_INTERVAL_MS + 4000);
    expect(state.repos.inbox.openInbox).toHaveBeenCalledOnce();
    await publisher.close(rawState);
  });

  it('reports an empty inbox as no age', async () => {
    const { publisher, rawState, state, ctx, progress } = setup();
    state.repos.inbox.openInbox.mockResolvedValue({ pending: 0 });
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(progress.snapshot().live).toMatchObject({ pending: 0, oldestAgeMs: 0 });
    expect(ctx.durations.inboxOldestAgeMs).toBe(0);
    await publisher.close(rawState);
  });

  it('shows a stop request on the job as a cancelling state', async () => {
    const { publisher, rawState, jobs, progress } = setup();
    jobs.getJob.mockResolvedValue({ cancelRequested: true });
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(progress.snapshot().state).toBe('cancelling');
    await publisher.close(rawState);
  });

  it('leaves the state alone when the job has no stop request or is gone', async () => {
    const { publisher, rawState, jobs, progress } = setup();
    jobs.getJob.mockResolvedValue(undefined);
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(progress.snapshot().state).toBe('running');
    await publisher.close(rawState);
  });

  it('does not look up a stop request for a periodic pass', async () => {
    const { publisher, rawState, jobs } = setup({ scanId: 'scan-1' });
    await publisher.notify('guild-1', rawState);
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(jobs.getJob).not.toHaveBeenCalled();
    await publisher.close(rawState);
  });

  it('logs a failed observation and keeps beating', async () => {
    const { publisher, rawState, state, logger } = setup();
    const failure = new Error('inbox unreadable');
    state.repos.inbox.openInbox.mockRejectedValue(failure);
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', err: failure },
      'Archive heartbeat observation deferred',
    );
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(state.repos.inbox.openInbox).toHaveBeenCalledTimes(2);
    await publisher.close(rawState);
  });

  it('does not start a second observation while one is still running', async () => {
    const { publisher, rawState, state } = setup();
    state.repos.inbox.openInbox.mockImplementation(() => new Promise(() => undefined));
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS * 3);
    expect(state.repos.inbox.openInbox).toHaveBeenCalledOnce();
    state.publication.heartbeatWork = undefined;
    clearInterval(state.publication.heartbeat);
  });

  it('stops beating for a replaced scan and once the worker stopped', async () => {
    const { publisher, rawState, state } = setup();
    await publisher.notify('guild-1', rawState, 'job-1');
    state.publication.scope = { generation: 'newer' };
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(state.repos.inbox.openInbox).not.toHaveBeenCalled();
    const other = setup();
    await other.publisher.notify('guild-1', other.rawState, 'job-1');
    other.ctx.stopped = true;
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(other.state.repos.inbox.openInbox).not.toHaveBeenCalled();
    clearInterval(state.publication.heartbeat);
    clearInterval(other.state.publication.heartbeat);
  });

  it('drops the backlog observation of a scan that was replaced while reading', async () => {
    const { publisher, rawState, state, progress } = setup();
    state.repos.inbox.openInbox.mockImplementation(async () => {
      state.publication.scope = { generation: 'newer' };
      return { pending: 9 };
    });
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS);
    expect(progress.snapshot().live).toBeUndefined();
    clearInterval(state.publication.heartbeat);
  });
});

describe('ProgressPublisher.close', () => {
  it('ends the heartbeat and forgets the scan', async () => {
    const { publisher, rawState, state } = setup();
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    await publisher.close(rawState);
    expect(state.publication).toMatchObject({
      heartbeat: undefined,
      notifications: undefined,
      scope: undefined,
      route: undefined,
    });
    const reads = state.repos.inbox.openInbox.mock.calls.length;
    await vi.advanceTimersByTimeAsync(ARCHIVE_PROGRESS_INTERVAL_MS * 3);
    expect(state.repos.inbox.openInbox.mock.calls.length).toBe(reads);
  });

  it('delivers the final snapshot at once when asked', async () => {
    const { publisher, rawState, state, jobs, progress } = setup();
    await publisher.notify('guild-1', rawState, 'job-1');
    await vi.advanceTimersByTimeAsync(0);
    progress.setPhase('verification');
    progress.finish('failed', 'boom');
    await publisher.close(rawState, true);
    expect(jobs.saveJobProgress).toHaveBeenCalledTimes(2);
    expect(jobs.saveJobProgress.mock.calls[1]![2]).toMatchObject({ state: 'failed' });
    expect(state.notifier.publish).toHaveBeenCalledTimes(2);
  });

  it('is harmless without a running scan', async () => {
    const { publisher, rawState } = setup({ noProgress: true });
    await expect(publisher.close(rawState, true)).resolves.toBeUndefined();
  });
});
