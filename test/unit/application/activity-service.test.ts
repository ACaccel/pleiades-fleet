/**
 * The activity service: a post without a record is withdrawn, closing
 * announces once, cancelling stops every job, and a restart closes what
 * expired while the bot was down.
 */
import { MessageFlags } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ok, err } from '../../../src/core/result';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import {
  activityCloseJobKey,
  activityStartJobKey,
  cancelActivity,
  closeActivity,
  createActivity,
  rebootActivityJobs,
  requestAnnouncementRefresh,
  type ActivityDeps,
} from '../../../src/application/activity/activity';
import { echoTranslator } from '../../fixtures/runtime';
import { cardButtonIds } from '../../fixtures/discord/v2-card';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';

const GUILD = 'g1';
const NOW = Date.UTC(2026, 0, 15, 12);

const doc = (overrides: Record<string, unknown> = {}) => ({
  activity_id: 'a1',
  message_id: 'a1',
  channel_id: 'c1',
  title: 'Games',
  creator_id: 'creator',
  expired_at: NOW + 60_000,
  status: 'open',
  participants: ['u1', 'u2'],
  attendance: [],
  ...overrides,
});

const build = (stored = doc()) => {
  const edit = vi.fn(async () => undefined);
  const send = vi.fn(async (_options: unknown) => ({
    id: 'a1',
    delete: vi.fn(async () => undefined),
  }));
  const channel = {
    isSendable: () => true,
    send,
    messages: { fetch: vi.fn(async () => ({ edit })) },
  };
  const activity = {
    create: vi.fn(async () => ok(stored)),
    findByActivityId: vi.fn(async () => ok(stored)),
    finish: vi.fn(async () => ok(true)),
    listAll: vi.fn(async () => ok([stored])),
    markStartNotified: vi.fn(async () => ok(true)),
  };
  const jobMap = new Map();
  const deps = {
    client: {
      guilds: {
        cache: new Map([[GUILD, { id: GUILD, channels: { cache: new Map([['c1', channel]]) } }]]),
      },
      channels: { fetch: vi.fn() },
    },
    registry: {
      getRepos: () => ({ activity }),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD],
    },
    jobMap,
    cardRefresher: new CardRefreshCoalescer(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    translator: echoTranslator(),
  } as unknown as ActivityDeps;
  return { deps, activity, send, edit, jobMap, channel };
};

// Only Date is faked: the service's default `now` and node-schedule read
// one fixed instant, so deadlines sit on a known side of it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => vi.useRealTimers());

describe('activity service', () => {
  it('coalesces join and leave redraws and lets the close edit land last', async () => {
    vi.useFakeTimers({ now: NOW });
    const { deps, activity, edit } = build();
    let release: () => void = () => undefined;
    edit.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
    );
    for (let i = 0; i < 3; i += 1) requestAnnouncementRefresh(deps, GUILD, 'a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(edit).toHaveBeenCalledTimes(1);

    activity.findByActivityId.mockResolvedValue(ok(doc({ status: 'closed' })));
    const closing = closeActivity(deps, GUILD, 'a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(edit).toHaveBeenCalledTimes(1);
    release();
    expect(await closing).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(edit).toHaveBeenCalledTimes(2);
    const last = (edit.mock.calls as unknown[][])[1]?.[0] as { components: unknown[] };
    expect(cardButtonIds(last.components)).not.toContain('activity|join');
  });

  it('withdraws the post when the record cannot be stored', async () => {
    const { deps, activity, send, channel } = build();
    activity.create.mockResolvedValueOnce(
      err(databaseErrorFrom(new Error('down'), { operation: 't' })) as never,
    );
    const guild = deps.client.guilds.cache.get(GUILD) as never;

    await expect(
      createActivity(deps, guild, channel as never, {
        title: 'Games',
        description: '',
        creator_id: 'creator',
        expired_at: NOW + 60_000,
      }),
    ).rejects.toThrow();
    const message = await send.mock.results[0]?.value;
    expect(message.delete).toHaveBeenCalled();
  });

  it('posts the card as a V2 message that pings nobody', async () => {
    const { deps, send, channel } = build();
    const guild = deps.client.guilds.cache.get(GUILD) as never;

    await createActivity(deps, guild, channel as never, {
      title: 'Games',
      description: '',
      creator_id: 'creator',
      expired_at: NOW + 60_000,
    });

    const payload = send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(payload).not.toHaveProperty('content');
    expect(payload).not.toHaveProperty('embeds');
  });

  it('converts a legacy embed announcement on its next edit', async () => {
    const { deps, edit } = build();

    await closeActivity(deps, GUILD, 'a1');

    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '',
        embeds: [],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      }),
    );
  });

  it('pings the participants once when sign-ups close', async () => {
    const { deps, activity, send } = build();

    expect(await closeActivity(deps, GUILD, 'a1')).toBe(true);
    activity.finish.mockResolvedValueOnce(ok(false));
    expect(await closeActivity(deps, GUILD, 'a1')).toBe(false);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      content: expect.stringContaining('replies:activity.closed_announcement'),
      allowedMentions: { users: ['u1', 'u2'] },
    });
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty('flags');
  });

  it('stops the close and start jobs when cancelled', async () => {
    const { deps, jobMap } = build();
    const cancelClose = vi.fn();
    const cancelStart = vi.fn();
    jobMap.set(activityCloseJobKey('a1'), { cancel: cancelClose });
    jobMap.set(activityStartJobKey('a1'), { cancel: cancelStart });

    expect(await cancelActivity(deps, GUILD, 'a1')).toBe(true);
    expect(cancelClose).toHaveBeenCalled();
    expect(cancelStart).toHaveBeenCalled();
  });

  it('closes an activity whose deadline passed while the bot was down', async () => {
    const { deps, activity } = build(doc({ expired_at: NOW - 1000 }));

    await rebootActivityJobs(deps);

    await vi.waitFor(() => expect(activity.finish).toHaveBeenCalled());
  });

  it('schedules the deadline and start reminder still ahead', async () => {
    const later = NOW + 3_600_000;
    const { deps, jobMap } = build(doc({ starts_at: later }));

    await rebootActivityJobs(deps);

    expect(jobMap.has(activityCloseJobKey('a1'))).toBe(true);
    expect(jobMap.has(activityStartJobKey('a1'))).toBe(true);
    for (const job of jobMap.values()) (job as { cancel: () => void }).cancel();
  });
});
