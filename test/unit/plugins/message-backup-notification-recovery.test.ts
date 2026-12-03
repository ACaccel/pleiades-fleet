import { describe, expect, it, vi } from 'vitest';

import type { ArchiveFullBackupJob } from '../../../src/core/archive/types';
import type { ArchiveProgressSnapshot } from '../../../src/core/archive/progress';
import {
  deliverArchiveScheduleNotice,
  publishArchivePeriodicSummary,
} from '../../../src/plugins/message-backup/runtime/backup-notifier';
import {
  NotificationRecovery,
  deferredRetryDelay,
} from '../../../src/plugins/message-backup/runtime/notification-recovery';
import { spyLogger } from '../../fixtures/runtime';

vi.mock('../../../src/plugins/message-backup/runtime/backup-notifier', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  deliverArchiveScheduleNotice: vi.fn(),
  publishArchivePeriodicSummary: vi.fn(),
}));

const NOW = 1_800_000_000_000;

const jobOf = (overrides: Partial<ArchiveFullBackupJob> = {}): ArchiveFullBackupJob =>
  ({
    jobId: 'job-1',
    command: 'full-backup',
    runId: 'run-1',
    options: { cutoff: NOW - 1000 },
    status: 'complete',
    createdAt: NOW - 5000,
    startedAt: NOW - 4000,
    finishedAt: NOW - 100,
    ...overrides,
  }) as ArchiveFullBackupJob;

const setup = (options: { stopped?: boolean; debugChannel?: unknown } = {}) => {
  const logger = spyLogger();
  const channel = 'debugChannel' in options ? options.debugChannel : { isSendable: () => true };
  const ctx = {
    stopped: options.stopped ?? false,
    scheduler: {
      run: vi.fn(async (_key: string, _lane: string, work: () => Promise<unknown>) => work()),
    },
    options: {
      logger,
      adminIds: ['admin-1'],
      translator: {},
      client: { rest: { delete: vi.fn() } },
      registry: { getChannel: vi.fn(() => channel) },
    },
  };
  const jobs = {
    abandonBackupNotification: vi.fn(async (..._args: unknown[]) => undefined),
    deferBackupNotification: vi.fn(async (..._args: unknown[]) => undefined),
    undeliveredBackupResults: vi.fn(async (..._args: unknown[]) => [] as ArchiveFullBackupJob[]),
  };
  const notifier = {
    publish: vi.fn(async (..._args: unknown[]): Promise<'sent' | 'released'> => 'sent'),
  };
  const periodicRuns = {
    current: vi.fn(async (): Promise<Record<string, unknown> | null> => null),
  };
  const schedule = { schedule: true };
  const state = {
    signal: new AbortController(),
    notifier,
    repos: { jobs },
    archive: { periodicRuns, schedule: vi.fn(() => schedule) },
  };
  const recovery = new NotificationRecovery(ctx as never);
  return {
    recovery,
    ctx,
    state: state as never,
    jobs,
    notifier,
    periodicRuns,
    logger,
    schedule,
    rawState: state,
  };
};

describe('deferredRetryDelay', () => {
  it('doubles from five seconds up to a five minute cap', () => {
    expect([0, 1, 2, 3, 6, 7, 20].map(deferredRetryDelay)).toEqual([
      5_000, 10_000, 20_000, 40_000, 300_000, 300_000, 300_000,
    ]);
  });
});

describe('NotificationRecovery.publishBackupResult', () => {
  it('publishes the saved result under the job key', async () => {
    const { recovery, state, notifier, ctx, logger } = setup();
    await recovery.publishBackupResult('guild-1', state, jobOf());
    expect(ctx.scheduler.run.mock.calls[0]![0]).toBe('notify:guild-1:job-1');
    expect(notifier.publish).toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({ jobId: 'job-1' }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns that the panel is gone when the notifier released it', async () => {
    const { recovery, state, notifier, logger } = setup();
    notifier.publish.mockResolvedValue('released');
    await recovery.publishBackupResult('guild-1', state, jobOf());
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1' },
      'Archive panel unavailable; result kept for /archive status',
    );
  });

  it('defers a failed edit with a back-off based on the attempt number', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const { recovery, state, notifier, jobs, logger } = setup();
    const failure = new Error('discord down');
    notifier.publish.mockRejectedValue(failure);
    await recovery.publishBackupResult(
      'guild-1',
      state,
      jobOf({ notification: { channelId: 'c', attempts: 2 } as never }),
    );
    expect(jobs.deferBackupNotification).toHaveBeenCalledExactlyOnceWith(
      'job-1',
      3,
      NOW + deferredRetryDelay(3),
    );
    expect(jobs.abandonBackupNotification).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1', attempts: 3, err: failure },
      'Archive result notification deferred',
    );
    vi.restoreAllMocks();
  });

  it('counts the first failure as attempt one when the job has no notification record', async () => {
    const { recovery, state, notifier, jobs } = setup();
    notifier.publish.mockRejectedValue(new Error('x'));
    await recovery.publishBackupResult('guild-1', state, jobOf());
    expect(jobs.deferBackupNotification.mock.calls[0]![1]).toBe(1);
  });

  it('abandons a result that failed twenty times', async () => {
    const { recovery, state, notifier, jobs, logger } = setup();
    notifier.publish.mockRejectedValue(new Error('still down'));
    await recovery.publishBackupResult(
      'guild-1',
      state,
      jobOf({ notification: { channelId: 'c', attempts: 19 } as never }),
    );
    expect(jobs.abandonBackupNotification).toHaveBeenCalledExactlyOnceWith('job-1');
    expect(jobs.deferBackupNotification).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ attempts: 20 }),
      'Archive result notification abandoned',
    );
  });

  it('logs when the retry could not be saved either', async () => {
    const { recovery, state, notifier, jobs, logger } = setup();
    notifier.publish.mockRejectedValue(new Error('x'));
    const saveError = new Error('db down');
    jobs.deferBackupNotification.mockRejectedValue(saveError);
    await expect(recovery.publishBackupResult('guild-1', state, jobOf())).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', jobId: 'job-1', err: saveError },
      'Archive notification retry could not be saved',
    );
  });
});

describe('NotificationRecovery.retryBackupResults', () => {
  it('republishes up to three undelivered results', async () => {
    const { recovery, state, jobs, notifier } = setup();
    jobs.undeliveredBackupResults.mockResolvedValue([jobOf({ jobId: 'a' }), jobOf({ jobId: 'b' })]);
    await recovery.retryBackupResults('guild-1', state);
    expect(jobs.undeliveredBackupResults).toHaveBeenCalledWith(expect.any(Number), 3);
    expect(notifier.publish.mock.calls.map((call) => call[0])).toEqual(['a', 'b']);
  });
});

describe('NotificationRecovery.deliverScheduleNotice', () => {
  const deliver = vi.mocked(deliverArchiveScheduleNotice);
  const schedule = { schedule: true } as never;

  it('does nothing once the worker stopped', async () => {
    const { recovery, ctx } = setup({ stopped: true });
    await recovery.deliverScheduleNotice('guild-1', schedule);
    expect(ctx.options.registry.getChannel).not.toHaveBeenCalled();
  });

  it('delivers to a sendable debug channel for the admins and the chosen slot', async () => {
    deliver.mockResolvedValueOnce({ kind: 'sent' } as never);
    const { recovery, ctx } = setup();
    await recovery.deliverScheduleNotice('guild-1', schedule, 'invalid-requests' as never);
    expect(ctx.options.registry.getChannel).toHaveBeenCalledWith('guild-1', 'debug');
    expect(deliver).toHaveBeenLastCalledWith(
      schedule,
      expect.objectContaining({ isSendable: expect.any(Function) }),
      ctx.options.translator,
      expect.any(Number),
      'invalid-requests',
      ['admin-1'],
    );
  });

  it('passes no channel when the debug channel is missing or cannot be sent to', async () => {
    deliver.mockResolvedValue({ kind: 'sent' } as never);
    const missing = setup({ debugChannel: undefined });
    await missing.recovery.deliverScheduleNotice('guild-1', schedule);
    expect(deliver.mock.lastCall![1]).toBeUndefined();
    const closed = setup({ debugChannel: { isSendable: () => false } });
    await closed.recovery.deliverScheduleNotice('guild-1', schedule);
    expect(deliver.mock.lastCall![1]).toBeUndefined();
    expect(deliver.mock.lastCall![4]).toBe('schedule');
  });

  it('logs a deferred notice as a warning and a refused one as an error', async () => {
    const { recovery, logger } = setup();
    const error = new Error('rate limited');
    deliver.mockResolvedValueOnce({ kind: 'deferred', retryAt: 99, error } as never);
    await recovery.deliverScheduleNotice('guild-1', schedule);
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', slot: 'schedule', retryAt: 99, err: error },
      'Archive schedule notice deferred',
    );
    deliver.mockResolvedValueOnce({ kind: 'abandoned', error } as never);
    await recovery.deliverScheduleNotice('guild-1', schedule);
    expect(logger.error).toHaveBeenCalledWith(
      { guildId: 'guild-1', slot: 'schedule', err: error },
      'Archive schedule notice refused by Discord; not retried',
    );
  });

  it('logs a notice that could not even be recorded', async () => {
    const { recovery, logger } = setup();
    const error = new Error('db down');
    deliver.mockRejectedValueOnce(error);
    await expect(recovery.deliverScheduleNotice('guild-1', schedule)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', slot: 'schedule', err: error },
      'Archive schedule notice not recorded',
    );
  });
});

describe('NotificationRecovery periodic panels', () => {
  const publish = vi.mocked(publishArchivePeriodicSummary);
  const snapshot = { scanId: 'run-1', updatedAt: NOW, gapCount: 2 } as ArchiveProgressSnapshot;
  const summary = { status: 'running' } as never;

  it('shows progress of the current pass with its schedule and gap count', async () => {
    publish.mockResolvedValue({ kind: 'sent' } as never);
    const { recovery, state, periodicRuns, ctx, schedule } = setup();
    periodicRuns.current.mockResolvedValue({
      runId: 'run-1',
      full: true,
      cutoff: NOW - 10,
      coverageFrom: NOW - 99,
      passStartedAt: NOW - 5,
    });
    await recovery.publishPeriodicProgress('guild-1', state, snapshot);
    expect(publish).toHaveBeenLastCalledWith(
      schedule,
      expect.anything(),
      ctx.options.client.rest,
      ctx.options.translator,
      expect.objectContaining({
        status: 'running',
        full: true,
        cutoff: NOW - 10,
        coverageFrom: NOW - 99,
        startedAt: NOW - 5,
        finishedAt: NOW,
        gapCount: 2,
        progress: snapshot,
      }),
    );
  });

  it('falls back to the cutoff when the pass has no start time', async () => {
    publish.mockResolvedValue({ kind: 'sent' } as never);
    const { recovery, state, periodicRuns } = setup();
    periodicRuns.current.mockResolvedValue({ runId: 'run-1', full: false, cutoff: NOW - 10 });
    await recovery.publishPeriodicProgress('guild-1', state, snapshot);
    expect(publish.mock.lastCall![4]).toMatchObject({ startedAt: NOW - 10 });
  });

  it.each([
    ['no current pass', null],
    ['another pass', { runId: 'other', full: false, cutoff: 1 }],
  ])('shows nothing for %s', async (_name, run) => {
    publish.mockClear();
    const { recovery, state, periodicRuns } = setup();
    periodicRuns.current.mockResolvedValue(run);
    await recovery.publishPeriodicProgress('guild-1', state, snapshot);
    expect(publish).not.toHaveBeenCalled();
  });

  it('does nothing for a summary once the worker stopped', async () => {
    publish.mockClear();
    const { recovery } = setup({ stopped: true });
    await recovery.publishPeriodicSummary('guild-1', { schedule: true } as never, summary);
    expect(publish).not.toHaveBeenCalled();
  });

  it('warns when the previous summary could not be deleted but keeps the new one', async () => {
    const deleteError = new Error('Unknown Message');
    publish.mockResolvedValue({ kind: 'sent', deleteError } as never);
    const { recovery, logger } = setup();
    await recovery.publishPeriodicSummary('guild-1', { schedule: true } as never, summary);
    expect(logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', err: deleteError },
      'Archive previous pass summary not deleted',
    );
  });

  it('stays quiet after a clean send and never fails the backup when posting throws', async () => {
    publish.mockResolvedValueOnce({ kind: 'sent' } as never);
    const quiet = setup();
    await quiet.recovery.publishPeriodicSummary('guild-1', { schedule: true } as never, summary);
    expect(quiet.logger.warn).not.toHaveBeenCalled();
    const failure = new Error('discord down');
    publish.mockRejectedValueOnce(failure);
    const failing = setup();
    await expect(
      failing.recovery.publishPeriodicSummary('guild-1', { schedule: true } as never, summary),
    ).resolves.toBeUndefined();
    expect(failing.logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', err: failure },
      'Archive pass summary not posted',
    );
  });
});
