import { afterEach, describe, expect, it, vi } from 'vitest';

import { BufferedUsageRecorder, NOOP_USAGE_RECORDER } from '../../../../src/application/usage';
import { DatabaseError } from '../../../../src/core/errors/external-service-error';
import { err, ok } from '../../../../src/core/result';
import { createFakeClock } from '../../../../src/core/time/clock';
import type { UsageRepo } from '../../../../src/persistence/repositories';
import { spyLogger } from '../../../fixtures/runtime';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 2026-12-07 10:00 in Taipei. */
const MORNING = Date.UTC(2026, 11, 7, 2, 0, 0);
/** End of 2026-12-07 in Taipei. */
const DAY_END = Date.UTC(2026, 11, 7, 16, 0, 0);

const dbError = (): DatabaseError =>
  new DatabaseError({
    code: 'DATABASE_NETWORK',
    messageKey: 'errors:db.network',
    context: { operation: 'test' },
  });

const fakeRepo = () => ({
  addDailyCounts: vi.fn<UsageRepo['addDailyCounts']>(async () => ok(undefined)),
  addMemberCounts: vi.fn<UsageRepo['addMemberCounts']>(async () => ok(undefined)),
  backfillDaily: vi.fn<UsageRepo['backfillDaily']>(),
});

const setup = (repos: Record<string, ReturnType<typeof fakeRepo> | undefined> = {}) => {
  const clock = createFakeClock(MORNING);
  const logger = spyLogger();
  const recorder = new BufferedUsageRecorder({
    botId: 'bot-1',
    timeZone: 'Asia/Taipei',
    memberRetentionDays: 365,
    repo: (guildId) => repos[guildId],
    clock,
    logger,
    flushIntervalMs: 1_000,
  });
  return { recorder, clock, logger };
};

afterEach(() => vi.useRealTimers());

describe('BufferedUsageRecorder', () => {
  it('aggregates features and member activity into one batch per guild', async () => {
    const repo = fakeRepo();
    const { recorder } = setup({ g1: repo });
    recorder.record('g1', 'cmd:/talk', 'u1');
    recorder.record('g1', 'cmd:/talk', 'u1');
    recorder.record('g1', 'feed:post:bluesky');
    recorder.recordMessage('g1', 'u1');
    recorder.recordMessage('g1', 'u2');
    await recorder.flush();

    expect(repo.addDailyCounts).toHaveBeenCalledTimes(1);
    expect(repo.addDailyCounts).toHaveBeenCalledWith('bot-1', [
      { day: '2026-12-07', feature: 'cmd:/talk', kind: 'interaction', count: 2 },
      { day: '2026-12-07', feature: 'feed:post:bluesky', kind: 'broadcast', count: 1 },
      { day: '2026-12-07', feature: 'guild:messages', kind: 'baseline', count: 2 },
    ]);
    const expiresAt = new Date(DAY_END + 365 * DAY_MS);
    expect(repo.addMemberCounts).toHaveBeenCalledWith('bot-1', [
      { day: '2026-12-07', member: 'u1', messages: 1, interactions: 2, expiresAt },
      { day: '2026-12-07', member: 'u2', messages: 1, interactions: 0, expiresAt },
    ]);
  });

  it('splits counts at the usage-zone midnight', async () => {
    const repo = fakeRepo();
    const { recorder, clock } = setup({ g1: repo });
    clock.set(DAY_END - 1);
    recorder.record('g1', 'btn:giveaway', 'u1');
    clock.set(DAY_END);
    recorder.record('g1', 'btn:giveaway', 'u1');
    await recorder.flush();
    const rows = repo.addDailyCounts.mock.calls[0]?.[1] ?? [];
    expect(rows.map((row) => [row.day, row.count])).toEqual([
      ['2026-12-07', 1],
      ['2026-12-08', 1],
    ]);
  });

  it('writes nothing when nothing was counted and clears the buffer after a flush', async () => {
    const repo = fakeRepo();
    const { recorder } = setup({ g1: repo });
    await recorder.flush();
    recorder.record('g1', 'gallery:open', 'u1');
    await recorder.flush();
    await recorder.flush();
    expect(repo.addDailyCounts).toHaveBeenCalledTimes(1);
  });

  it('drops a failing flush, warns once per streak and logs the recovery', async () => {
    const repo = fakeRepo();
    const { recorder, logger } = setup({ g1: repo });
    repo.addDailyCounts.mockResolvedValueOnce(err(dbError()));
    repo.addDailyCounts.mockRejectedValueOnce(new Error('socket closed'));
    recorder.record('g1', 'cmd:/talk', 'u1');
    await recorder.flush();
    recorder.record('g1', 'cmd:/talk', 'u1');
    recorder.record('g1', 'cmd:/talk', 'u1');
    await recorder.flush();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ guilds: ['g1'] });

    recorder.record('g1', 'cmd:/talk', 'u1');
    await recorder.flush();
    expect(logger.info).toHaveBeenCalledWith(
      { dropped: 3 },
      'usage: flush recovered; counters are written again',
    );
    // The dropped minutes are not retried.
    expect(repo.addDailyCounts.mock.calls.at(-1)?.[1]).toEqual([
      { day: '2026-12-07', feature: 'cmd:/talk', kind: 'interaction', count: 1 },
    ]);
  });

  it('treats a guild without a database as a failure and keeps other guilds', async () => {
    const repo = fakeRepo();
    const { recorder, logger } = setup({ g1: repo, g2: undefined });
    recorder.record('g1', 'cmd:/talk', 'u1');
    recorder.record('g2', 'cmd:/talk', 'u1');
    await recorder.flush();
    expect(repo.addDailyCounts).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ guilds: ['g2'] });
  });

  it('never throws into the caller for an unknown feature', async () => {
    const repo = fakeRepo();
    const { recorder } = setup({ g1: repo });
    expect(() => recorder.record('g1', 'mystery:x' as never, 'u1')).not.toThrow();
    await recorder.flush();
    expect(repo.addDailyCounts).not.toHaveBeenCalled();
  });

  it('flushes on its interval once started', async () => {
    vi.useFakeTimers();
    const repo = fakeRepo();
    const { recorder } = setup({ g1: repo });
    recorder.start();
    recorder.record('g1', 'modal:announce', 'u1');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(repo.addDailyCounts).toHaveBeenCalledTimes(1);
    await recorder.stop();
  });

  it('flushes what is left on stop', async () => {
    const repo = fakeRepo();
    const { recorder } = setup({ g1: repo });
    recorder.start();
    recorder.record('g1', 'select:help', 'u1');
    await recorder.stop();
    expect(repo.addDailyCounts).toHaveBeenCalledTimes(1);
  });

  it('gives up the final flush after the shutdown budget', async () => {
    vi.useFakeTimers();
    const repo = fakeRepo();
    repo.addDailyCounts.mockReturnValue(new Promise(() => undefined));
    const { recorder, logger } = setup({ g1: repo });
    recorder.record('g1', 'select:help', 'u1');
    const stopped = recorder.stop(500);
    await vi.advanceTimersByTimeAsync(500);
    await stopped;
    expect(logger.warn).toHaveBeenCalledWith(
      { timeoutMs: 500 },
      'usage: final flush did not finish before shutdown',
    );
  });
});

describe('NOOP_USAGE_RECORDER', () => {
  it('ignores every call', () => {
    expect(() => {
      NOOP_USAGE_RECORDER.record('g1', 'cmd:/talk', 'u1');
      NOOP_USAGE_RECORDER.recordMessage('g1', 'u1');
    }).not.toThrow();
  });
});
