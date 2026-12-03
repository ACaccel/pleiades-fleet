/**
 * Guard and failure paths of the activity service: missing databases or
 * guilds, unreachable channels, failed writes and reminders that are late,
 * stale, repeated or for a cancelled activity.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ok, err } from '../../../src/core/result';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import {
  activityCloseJobKey,
  activityStartJobKey,
  cancelActivity,
  closeActivity,
  rebootActivityJobs,
  recordAttendance,
  type ActivityDeps,
} from '../../../src/application/activity/activity';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import type { Translator } from '../../../src/core/i18n';
import { spyLogger } from '../../fixtures/runtime';

const GUILD = 'g1';
const NOW = Date.UTC(2026, 0, 15, 12);
/** Echoes the key with its parameters, so assertions see the mentions a message carries. */
const translator: Translator = {
  t: (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`),
  tStrict: (key) => key,
  listMissingKeys: () => ({ en: [], 'zh-TW': [] }),
};
const failure = () => databaseErrorFrom(new Error('down'), { operation: 'test' });

const doc = (overrides: Record<string, unknown> = {}) => ({
  activity_id: 'a1',
  message_id: 'm1',
  channel_id: 'c1',
  title: 'Games',
  creator_id: 'creator',
  expired_at: NOW + 60_000,
  status: 'open',
  participants: ['u1', 'u2'],
  attendance: [],
  ...overrides,
});

interface BuildOptions {
  stored?: ReturnType<typeof doc> | undefined;
  repos?: boolean;
  guild?: boolean;
  /** Channel cached in the guild; otherwise it is fetched from the client. */
  cached?: boolean;
  sendable?: boolean;
  fetched?: unknown;
}
const build = (options: BuildOptions = {}) => {
  const stored = 'stored' in options ? options.stored : doc();
  const edit = vi.fn(async () => undefined);
  const send = vi.fn(async (_payload: unknown) => ({ id: 'm1' }));
  const channel = {
    isSendable: () => options.sendable ?? true,
    send,
    messages: { fetch: vi.fn(async () => ({ edit })) },
  };
  const activity = {
    findByActivityId: vi.fn(async () => ok(stored)),
    finish: vi.fn(async () => ok(true)),
    listAll: vi.fn(async () => ok(stored ? [stored] : [])),
    markStartNotified: vi.fn(async () => ok(true)),
    addAttendance: vi.fn(async () => ok(undefined)),
  };
  const fetchChannel = vi.fn(async (_id: string) => options.fetched ?? null);
  const logger = spyLogger();
  const jobMap = new Map();
  const deps = {
    client: {
      guilds: {
        cache: new Map(
          options.guild === false
            ? []
            : [
                [
                  GUILD,
                  {
                    id: GUILD,
                    channels: {
                      cache: new Map(options.cached === false ? [] : [['c1', channel]]),
                    },
                  },
                ],
              ],
        ),
      },
      channels: { fetch: fetchChannel },
    },
    registry: {
      getRepos: () => (options.repos === false ? undefined : { activity }),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD],
    },
    jobMap,
    cardRefresher: new CardRefreshCoalescer(),
    logger,
    translator,
  } as unknown as ActivityDeps;
  return { deps, activity, send, edit, fetchChannel, logger, jobMap, channel };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('activity service without a database or guild', () => {
  it('does nothing and reports false when the guild has no database', async () => {
    const { deps, activity } = build({ repos: false });
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(false);
    expect(await cancelActivity(deps, GUILD, 'a1')).toBe(false);
    await recordAttendance(deps, GUILD, 'a1', ['u1'], 2);
    expect(activity.finish).not.toHaveBeenCalled();
    expect(activity.addAttendance).not.toHaveBeenCalled();
  });

  it('closes without announcing when the guild left the cache', async () => {
    const { deps, activity, send } = build({ guild: false });
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(true);
    expect(activity.finish).toHaveBeenCalledWith('a1', ['open'], 'closed', expect.any(Date));
    expect(send).not.toHaveBeenCalled();
  });

  it('closes without announcing when the activity record is gone', async () => {
    const { deps, send } = build({ stored: undefined });
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('activity service failures', () => {
  it('surfaces a failed status write when closing or cancelling', async () => {
    const { deps, activity, send } = build();
    activity.finish.mockResolvedValue(err(failure()) as never);
    await expect(closeActivity(deps, GUILD, 'a1')).rejects.toThrow();
    await expect(cancelActivity(deps, GUILD, 'a1')).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('surfaces a failed read while redrawing the card after a status change', async () => {
    const { deps, activity } = build();
    activity.findByActivityId.mockResolvedValue(err(failure()) as never);
    await expect(closeActivity(deps, GUILD, 'a1')).rejects.toThrow();
  });

  it('logs a card that cannot be edited and still announces the close', async () => {
    const { deps, edit, send, logger } = build();
    const failureToEdit = new Error('missing access');
    edit.mockRejectedValueOnce(failureToEdit);
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(true);
    expect(logger.error).toHaveBeenCalledWith({ err: failureToEdit }, 'errorLogger');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('records attendance, redraws the card and surfaces a failed write', async () => {
    const { deps, activity, edit } = build();
    await recordAttendance(deps, GUILD, 'a1', ['u1'], 2, 123);
    expect(activity.addAttendance).toHaveBeenCalledWith('a1', {
      at: 123,
      present: ['u1'],
      total: 2,
    });
    expect(edit).toHaveBeenCalledTimes(1);
    activity.addAttendance.mockResolvedValueOnce(err(failure()) as never);
    await expect(recordAttendance(deps, GUILD, 'a1', [], 2)).rejects.toThrow();
    expect(edit).toHaveBeenCalledTimes(1);
  });
});

describe('activity announcements', () => {
  it('fetches the channel when it is not cached and pings from there', async () => {
    const { deps, send, channel, fetchChannel } = build({ cached: false });
    fetchChannel.mockResolvedValue(channel);
    await closeActivity(deps, GUILD, 'a1');
    expect(fetchChannel).toHaveBeenCalledWith('c1');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each<[string, BuildOptions]>([
    ['cannot be fetched', { cached: false, fetched: null }],
    ['is not sendable', { sendable: false }],
  ])('skips the ping when the channel %s', async (_name, options) => {
    const { deps, send, edit } = build(options);
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(true);
    expect(send).not.toHaveBeenCalled();
    if (options.sendable === false) expect(edit).not.toHaveBeenCalled();
  });

  it('skips the ping when the channel fetch rejects', async () => {
    const { deps, send, fetchChannel } = build({ cached: false });
    fetchChannel.mockRejectedValueOnce(new Error('unknown channel'));
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('names no one when nobody signed up and caps the pings at 100', async () => {
    const empty = build({ stored: doc({ participants: [] }) });
    await closeActivity(empty.deps, GUILD, 'a1');
    expect(empty.send.mock.calls[0]?.[0]).toMatchObject({
      content: expect.stringContaining('"mentions":"replies:activity.none"'),
      allowedMentions: { users: [] },
    });
    const crowd = Array.from({ length: 130 }, (_, index) => `u${index}`);
    const full = build({ stored: doc({ participants: crowd }) });
    await closeActivity(full.deps, GUILD, 'a1');
    const payload = full.send.mock.calls[0]?.[0] as { allowedMentions: { users: string[] } };
    expect(payload.allowedMentions.users).toEqual(crowd.slice(0, 100));
    expect(payload).toMatchObject({ content: expect.stringContaining('<@u99>') });
    expect(JSON.stringify(payload)).not.toContain('<@u100>');
  });
});

describe('activity reminders after a restart', () => {
  const reboot = async (stored: ReturnType<typeof doc>, options: BuildOptions = {}) => {
    const built = build({ stored, ...options });
    await rebootActivityJobs(built.deps, undefined, NOW);
    return built;
  };

  it('sends a reminder that is late by less than an hour at once, once', async () => {
    const { activity, send } = await reboot(doc({ starts_at: NOW - 5 * 60_000 }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(activity.markStartNotified).toHaveBeenCalledWith('a1');
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      content: expect.stringContaining('replies:activity.starting'),
      allowedMentions: { users: ['u1', 'u2'] },
    });
  });

  it('skips a reminder more than an hour late, one already sent and one of a cancelled activity', async () => {
    for (const stored of [
      doc({ starts_at: NOW - 2 * 3_600_000 }),
      doc({ starts_at: NOW - 60_000, start_notified: true }),
      doc({ starts_at: NOW - 60_000, status: 'cancelled' }),
    ]) {
      const { activity, jobMap } = await reboot(stored);
      expect(activity.markStartNotified).not.toHaveBeenCalled();
      expect(jobMap.has(activityStartJobKey('a1'))).toBe(false);
    }
  });

  it('does not close an activity that is already closed and keeps its start job', async () => {
    const { activity, jobMap } = await reboot(
      doc({ status: 'closed', starts_at: NOW + 3_600_000 }),
    );
    expect(activity.finish).not.toHaveBeenCalled();
    expect(jobMap.has(activityCloseJobKey('a1'))).toBe(false);
    expect(jobMap.has(activityStartJobKey('a1'))).toBe(true);
    for (const job of jobMap.values()) (job as { cancel: () => void }).cancel();
  });

  it('treats a record without status as open', async () => {
    const { activity } = await reboot(doc({ status: undefined, expired_at: NOW - 1 }));
    await vi.waitFor(() => expect(activity.finish).toHaveBeenCalled());
  });

  it('does not announce a start that was already marked, nor one of a vanished record', async () => {
    const marked = build({ stored: doc({ starts_at: NOW - 60_000 }) });
    marked.activity.markStartNotified.mockResolvedValue(ok(false));
    await rebootActivityJobs(marked.deps, undefined, NOW);
    await vi.waitFor(() => expect(marked.activity.markStartNotified).toHaveBeenCalled());
    expect(marked.send).not.toHaveBeenCalled();

    const gone = build({ stored: doc({ starts_at: NOW - 60_000 }) });
    gone.activity.findByActivityId.mockResolvedValue(ok(undefined));
    await rebootActivityJobs(gone.deps, undefined, NOW);
    await vi.waitFor(() => expect(gone.activity.findByActivityId).toHaveBeenCalled());
    expect(gone.activity.markStartNotified).not.toHaveBeenCalled();
  });

  it('skips the reminder when the guild left or the activity was cancelled meanwhile', async () => {
    const away = build({ stored: doc({ starts_at: NOW - 60_000 }), guild: false });
    await rebootActivityJobs(away.deps, undefined, NOW);
    expect(away.activity.findByActivityId).not.toHaveBeenCalled();

    const cancelled = build({ stored: doc({ starts_at: NOW - 60_000 }) });
    cancelled.activity.findByActivityId.mockResolvedValue(ok(doc({ status: 'cancelled' })));
    await rebootActivityJobs(cancelled.deps, undefined, NOW);
    await vi.waitFor(() => expect(cancelled.activity.findByActivityId).toHaveBeenCalled());
    expect(cancelled.activity.markStartNotified).not.toHaveBeenCalled();
  });

  it('logs a reminder whose database read or write fails', async () => {
    const reading = build({ stored: doc({ starts_at: NOW - 60_000 }) });
    reading.activity.findByActivityId.mockResolvedValue(err(failure()) as never);
    await rebootActivityJobs(reading.deps, undefined, NOW);
    await vi.waitFor(() => expect(reading.logger.error).toHaveBeenCalled());

    const marking = build({ stored: doc({ starts_at: NOW - 60_000 }) });
    marking.activity.markStartNotified.mockResolvedValue(err(failure()) as never);
    await rebootActivityJobs(marking.deps, undefined, NOW);
    await vi.waitFor(() => expect(marking.logger.error).toHaveBeenCalled());
    expect(marking.send).not.toHaveBeenCalled();
  });

  it('rebuilds only the recovered guild and skips guilds without a database', async () => {
    const { deps, activity } = build({ repos: false });
    await rebootActivityJobs(deps, GUILD, NOW);
    expect(activity.listAll).not.toHaveBeenCalled();
    const recovered = build();
    await rebootActivityJobs(recovered.deps, GUILD, NOW);
    expect(recovered.activity.listAll).toHaveBeenCalledTimes(1);
    for (const job of recovered.jobMap.values()) (job as { cancel: () => void }).cancel();
  });
});
