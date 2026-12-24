/**
 * Guard and failure paths of the giveaway service: missing guilds,
 * databases and channels, failed writes, entries that race the deadline and
 * recovery after a restart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { err, ok } from '../../../src/core/result';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import {
  deleteGiveaway,
  findGiveaway,
  GIVEAWAY_DRAW_GIVE_UP_MS,
  GIVEAWAY_DRAW_POSTPONE_MS,
  giveawayAnnouncement,
  giveawayJobKey,
  rebootGiveawayJobs,
  runGiveawayDraw,
  scheduleGiveaway,
  toggleGiveawayEntry,
  type GiveawayDeps,
} from '../../../src/application/giveaway/giveaway';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import { spyLogger } from '../../fixtures/runtime';
import type { Translator } from '../../../src/core/i18n';
import type { Channel } from 'discord.js';

const GUILD = 'g1';
const MESSAGE = 'm1';
const NOW = Date.UTC(2026, 0, 15, 12);
const failure = () => databaseErrorFrom(new Error('down'), { operation: 'test' });
const unknownChannel = () => Object.assign(new Error('Unknown Channel'), { code: 10003 });
const unknownMessage = () => Object.assign(new Error('Unknown Message'), { code: 10008 });
const translator: Translator = {
  t: (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`),
  tStrict: (key) => key,
  listMissingKeys: () => ({ en: [], 'zh-TW': [] }),
};

const stored = (overrides: Record<string, unknown> = {}) => ({
  channel_id: 'c1',
  message_id: MESSAGE,
  winner_num: 1,
  prize: 'Prize',
  prize_owner_id: 'owner',
  end_time: NOW + 60_000,
  description: 'notes',
  participants: ['u1'],
  ...overrides,
});

interface BuildOptions {
  record?: ReturnType<typeof stored> | null;
  guild?: boolean;
  repos?: boolean;
  cached?: boolean;
  sendable?: boolean;
  fetched?: unknown;
  debugChannel?: { isSendable: () => boolean; send: ReturnType<typeof vi.fn> };
  guildIds?: string[];
}
const build = (options: BuildOptions = {}) => {
  const record = 'record' in options ? options.record : stored();
  const edit = vi.fn(async (_payload: unknown) => undefined);
  const message = { embeds: [], edit };
  const channel = {
    isSendable: () => options.sendable ?? true,
    messages: { fetch: vi.fn(async (_id: string) => message) },
    send: vi.fn(async (_payload: unknown) => ({ id: 'posted' })),
  };
  const giveaway = {
    findByMessageId: vi.fn(async (_id: string) => ok(record)),
    deleteByMessageId: vi.fn(async (_id: string) => ok(true)),
    addParticipant: vi.fn(async (_id: string, _user: string) => ok(true)),
    removeParticipant: vi.fn(async (_id: string, _user: string) => ok(true)),
    listAll: vi.fn(async () => ok(record ? [record] : [])),
  };
  const members = new Map([['u1', { id: 'u1' }]]);
  const fetchChannel = vi.fn(async (_id: string) => options.fetched ?? null);
  const logger = spyLogger();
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
                    channels: { cache: new Map(options.cached === false ? [] : [['c1', channel]]) },
                    members: { cache: members, fetch: vi.fn(async () => undefined) },
                  },
                ],
              ],
        ),
      },
      channels: { fetch: fetchChannel },
    },
    registry: {
      getRepos: () => (options.repos === false ? undefined : { giveaway }),
      getChannel: () => options.debugChannel,
      listGuildIds: () => options.guildIds ?? [GUILD],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    logger,
    translator,
  } as unknown as GiveawayDeps;
  return { deps, giveaway, channel, edit, message, fetchChannel, logger };
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('giveawayAnnouncement', () => {
  const when = new Date(NOW + 60_000);
  it('returns the message ID of the posted card and nothing for a channel that cannot send', async () => {
    const { deps, channel } = build();
    expect(
      await giveawayAnnouncement(
        channel as unknown as Channel,
        'Prize',
        'owner',
        1,
        when,
        '',
        deps,
      ),
    ).toBe('posted');
    expect(channel.send).toHaveBeenCalledTimes(1);
    const silent = { isSendable: () => false, send: vi.fn() } as unknown as Channel;
    expect(await giveawayAnnouncement(silent, 'Prize', 'owner', 1, when, '', deps)).toBeNull();
  });
});

describe('findGiveaway', () => {
  it('is false without a guild, a database or a record and true for a stored one', async () => {
    expect(await findGiveaway(build({ guild: false }).deps, GUILD, MESSAGE)).toBe(false);
    expect(await findGiveaway(build({ repos: false }).deps, GUILD, MESSAGE)).toBe(false);
    expect(await findGiveaway(build({ record: null }).deps, GUILD, MESSAGE)).toBe(false);
    expect(await findGiveaway(build().deps, GUILD, MESSAGE)).toBe(true);
  });

  it('rethrows a failed lookup', async () => {
    const { deps, giveaway } = build();
    giveaway.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(findGiveaway(deps, GUILD, MESSAGE)).rejects.toThrow();
  });
});

describe('scheduleGiveaway preconditions', () => {
  it('names the precondition that failed', async () => {
    expect(await scheduleGiveaway(build({ guild: false }).deps, GUILD, MESSAGE)).toEqual({
      status: 'guild_not_found',
    });
    expect(await scheduleGiveaway(build({ repos: false }).deps, GUILD, MESSAGE)).toEqual({
      status: 'no_db',
    });
    expect(await scheduleGiveaway(build({ record: null }).deps, GUILD, MESSAGE)).toEqual({
      status: 'giveaway_not_found',
    });
  });

  it('finds the channel through the API when the cache lacks it, and reports it missing otherwise', async () => {
    const fromApi = build({ cached: false });
    fromApi.fetchChannel.mockResolvedValue(fromApi.channel);
    expect(await scheduleGiveaway(fromApi.deps, GUILD, MESSAGE)).toEqual({ status: 'completed' });
    expect(fromApi.fetchChannel).toHaveBeenCalledWith('c1');

    const missing = build({ cached: false });
    expect(await scheduleGiveaway(missing.deps, GUILD, MESSAGE)).toEqual({
      status: 'channel_not_found',
    });
    const rejected = build({ cached: false });
    rejected.fetchChannel.mockRejectedValue(unknownChannel());
    expect(await scheduleGiveaway(rejected.deps, GUILD, MESSAGE)).toEqual({
      status: 'channel_not_found',
    });
    const mute = build({ sendable: false });
    expect(await scheduleGiveaway(mute.deps, GUILD, MESSAGE)).toEqual({
      status: 'channel_not_found',
    });
  });

  it('reports a card that was deleted and keeps the record', async () => {
    const { deps, channel, giveaway } = build();
    channel.messages.fetch.mockRejectedValueOnce(unknownMessage());
    expect(await scheduleGiveaway(deps, GUILD, MESSAGE)).toEqual({ status: 'message_not_found' });
    expect(giveaway.deleteByMessageId).not.toHaveBeenCalled();
  });

  it('rethrows failed reads and writes', async () => {
    const reading = build();
    reading.giveaway.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(scheduleGiveaway(reading.deps, GUILD, MESSAGE)).rejects.toThrow();
    const writing = build();
    writing.giveaway.deleteByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(scheduleGiveaway(writing.deps, GUILD, MESSAGE)).rejects.toThrow();
  });

  it('announces that nobody entered when the record has no entrants field', async () => {
    const { deps, channel } = build({ record: stored({ participants: undefined }) });
    expect(await scheduleGiveaway(deps, GUILD, MESSAGE)).toEqual({ status: 'completed' });
    expect(channel.send.mock.calls[0]?.[0]).toMatchObject({
      content: 'replies:giveaway.result_no_participants{"prize":"Prize"}',
      allowedMentions: { users: [] },
    });
  });
});

describe('deleteGiveaway failures', () => {
  it('names the precondition that failed', async () => {
    expect(await deleteGiveaway(build({ guild: false }).deps, GUILD, MESSAGE)).toEqual({
      status: 'guild_not_found',
    });
    expect(await deleteGiveaway(build({ repos: false }).deps, GUILD, MESSAGE)).toEqual({
      status: 'no_db',
    });
  });

  it('rethrows a failed lookup or delete before touching the card', async () => {
    const reading = build();
    reading.giveaway.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(deleteGiveaway(reading.deps, GUILD, MESSAGE)).rejects.toThrow();
    const writing = build();
    writing.giveaway.deleteByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(deleteGiveaway(writing.deps, GUILD, MESSAGE)).rejects.toThrow();
    expect(writing.edit).not.toHaveBeenCalled();
  });

  it('still reports deleted when the card is unreachable, and warns when the edit fails', async () => {
    const unreachable = build({ sendable: false });
    expect(await deleteGiveaway(unreachable.deps, GUILD, MESSAGE)).toEqual({ status: 'deleted' });
    expect(unreachable.edit).not.toHaveBeenCalled();
    expect(unreachable.logger.warn).not.toHaveBeenCalled();

    const broken = build();
    broken.edit.mockRejectedValueOnce(new Error('missing access'));
    expect(await deleteGiveaway(broken.deps, GUILD, MESSAGE)).toEqual({ status: 'deleted' });
    expect(broken.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: GUILD, messageId: MESSAGE }),
      'could not mark giveaway cancelled',
    );
  });
});

describe('toggleGiveawayEntry', () => {
  it('has ended without a guild, a database, a record or after the deadline', async () => {
    expect(await toggleGiveawayEntry(build({ guild: false }).deps, GUILD, MESSAGE, 'u2')).toBe(
      'ended',
    );
    expect(await toggleGiveawayEntry(build({ repos: false }).deps, GUILD, MESSAGE, 'u2')).toBe(
      'ended',
    );
    expect(await toggleGiveawayEntry(build({ record: null }).deps, GUILD, MESSAGE, 'u2')).toBe(
      'ended',
    );
    const { deps, giveaway } = build();
    expect(await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW + 60_000)).toBe('ended');
    expect(giveaway.addParticipant).not.toHaveBeenCalled();
  });

  it('enters a new member, withdraws a member already in and rejects a withdrawal that finds nothing', async () => {
    const { deps, giveaway } = build();
    expect(await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW)).toBe('entered');
    giveaway.addParticipant.mockResolvedValueOnce(ok(false));
    expect(await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW)).toBe('withdrawn');
    expect(giveaway.removeParticipant).toHaveBeenCalledWith(MESSAGE, 'u2');
    giveaway.addParticipant.mockResolvedValueOnce(ok(false));
    giveaway.removeParticipant.mockResolvedValueOnce(ok(false));
    expect(await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW)).toBe('ended');
  });

  it('rethrows failed reads and writes', async () => {
    const reading = build();
    reading.giveaway.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(toggleGiveawayEntry(reading.deps, GUILD, MESSAGE, 'u2', NOW)).rejects.toThrow();
    const adding = build();
    adding.giveaway.addParticipant.mockResolvedValueOnce(err(failure()) as never);
    await expect(toggleGiveawayEntry(adding.deps, GUILD, MESSAGE, 'u2', NOW)).rejects.toThrow();
    const removing = build();
    removing.giveaway.addParticipant.mockResolvedValueOnce(ok(false));
    removing.giveaway.removeParticipant.mockResolvedValueOnce(err(failure()) as never);
    await expect(toggleGiveawayEntry(removing.deps, GUILD, MESSAGE, 'u2', NOW)).rejects.toThrow();
  });

  it('redraws the open card with the stored record', async () => {
    const { deps, edit } = build();
    await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ended', ok(stored({ end_time: NOW - 1 }))],
    ['vanished', ok(null)],
  ])('leaves the card alone when the record %s before the redraw', async (_name, later) => {
    const { deps, giveaway, edit } = build();
    giveaway.findByMessageId.mockResolvedValueOnce(ok(stored()));
    giveaway.findByMessageId.mockResolvedValueOnce(later as never);
    expect(await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW)).toBe('entered');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(giveaway.findByMessageId).toHaveBeenCalledTimes(2);
    expect(edit).not.toHaveBeenCalled();
  });

  it('logs a redraw that fails and keeps the entry', async () => {
    const { deps, giveaway, logger } = build();
    giveaway.findByMessageId.mockResolvedValueOnce(ok(stored()));
    giveaway.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    expect(await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW)).toBe('entered');
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.error).toHaveBeenCalled();
  });

  it('skips the redraw when the card channel cannot send', async () => {
    const { deps, edit } = build({ sendable: false });
    await toggleGiveawayEntry(deps, GUILD, MESSAGE, 'u2', NOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(edit).not.toHaveBeenCalled();
  });
});

describe('runGiveawayDraw outcomes', () => {
  it('drops the record when the card or its channel is gone and warns', async () => {
    const card = build();
    card.channel.messages.fetch.mockRejectedValueOnce(unknownMessage());
    await runGiveawayDraw(card.deps, GUILD, MESSAGE);
    expect(card.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE);
    expect(card.logger.warn).toHaveBeenCalledWith(
      { guildId: GUILD, messageId: MESSAGE, outcome: 'message_not_found' },
      'giveaway draw did not complete',
    );
    const channel = build({ sendable: false });
    await runGiveawayDraw(channel.deps, GUILD, MESSAGE);
    expect(channel.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE);
    const deleted = build({ cached: false });
    deleted.fetchChannel.mockRejectedValue(unknownChannel());
    await runGiveawayDraw(deleted.deps, GUILD, MESSAGE);
    expect(deleted.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE);
    expect(deleted.deps.jobMap.has(giveawayJobKey(MESSAGE))).toBe(false);
  });

  it('only warns for other outcomes and surfaces a failed cleanup', async () => {
    const gone = build({ record: null });
    await runGiveawayDraw(gone.deps, GUILD, MESSAGE);
    expect(gone.giveaway.deleteByMessageId).not.toHaveBeenCalled();
    expect(gone.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'giveaway_not_found' }),
      'giveaway draw did not complete',
    );
    const noGuild = build({ guild: false });
    await runGiveawayDraw(noGuild.deps, GUILD, MESSAGE);
    expect(noGuild.giveaway.deleteByMessageId).not.toHaveBeenCalled();

    const failing = build({ sendable: false });
    failing.giveaway.deleteByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(runGiveawayDraw(failing.deps, GUILD, MESSAGE)).rejects.toThrow();
  });
});

describe('runGiveawayDraw when Discord fails to answer', () => {
  const serverError = () => Object.assign(new Error('Internal Server Error'), { status: 500 });

  const expectPostponed = (built: ReturnType<typeof build>) => {
    expect(built.giveaway.deleteByMessageId).not.toHaveBeenCalled();
    expect(built.channel.send).not.toHaveBeenCalled();
    expect(built.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: GUILD,
        messageId: MESSAGE,
        outcome: 'discord_unavailable',
      }),
      'giveaway draw postponed: Discord could not be reached',
    );
    const job = built.deps.jobMap.get(giveawayJobKey(MESSAGE));
    expect(job?.nextInvocation()?.getTime()).toBe(NOW + GIVEAWAY_DRAW_POSTPONE_MS);
    job?.cancel();
  };

  it('keeps the giveaway and retries later when the channel fetch fails', async () => {
    const built = build({ cached: false });
    built.fetchChannel.mockRejectedValue(serverError());
    expect(await scheduleGiveaway(built.deps, GUILD, MESSAGE)).toMatchObject({
      status: 'discord_unavailable',
    });
    await runGiveawayDraw(built.deps, GUILD, MESSAGE);
    expectPostponed(built);
  });

  it('drops the giveaway once the draw has failed for a day past its end time', async () => {
    const built = build({ record: stored({ end_time: NOW - GIVEAWAY_DRAW_GIVE_UP_MS }) });
    built.channel.messages.fetch.mockRejectedValue(serverError());
    await runGiveawayDraw(built.deps, GUILD, MESSAGE);
    expect(built.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE);
    expect(built.deps.jobMap.has(giveawayJobKey(MESSAGE))).toBe(false);
    expect(built.logger.warn).not.toHaveBeenCalled();
  });

  it('still retries just before the give-up limit', async () => {
    const built = build({ record: stored({ end_time: NOW - GIVEAWAY_DRAW_GIVE_UP_MS + 1 }) });
    built.channel.messages.fetch.mockRejectedValue(serverError());
    await runGiveawayDraw(built.deps, GUILD, MESSAGE);
    expectPostponed(built);
  });

  it('keeps the giveaway and retries later when the card fetch fails', async () => {
    const built = build();
    built.channel.messages.fetch.mockRejectedValue(serverError());
    await runGiveawayDraw(built.deps, GUILD, MESSAGE);
    expectPostponed(built);
  });

  it('keeps the giveaway when the bot lost access to the channel', async () => {
    const built = build({ cached: false });
    built.fetchChannel.mockRejectedValue(
      Object.assign(new Error('Missing Access'), { code: 50001 }),
    );
    await runGiveawayDraw(built.deps, GUILD, MESSAGE);
    expectPostponed(built);
  });
});

describe('rebootGiveawayJobs', () => {
  it('schedules a future draw that runs only while the giveaway is still stored', async () => {
    const { deps, giveaway, channel } = build();
    await rebootGiveawayJobs(deps);
    const job = deps.jobMap.get(giveawayJobKey(MESSAGE))!;
    expect(job.nextInvocation()?.getTime()).toBe(NOW + 60_000);

    giveaway.findByMessageId.mockResolvedValue(ok(null as never));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(channel.send).not.toHaveBeenCalled();
    job.cancel();

    const live = build();
    await rebootGiveawayJobs(live.deps);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(live.channel.send).toHaveBeenCalledTimes(1);
  });

  it('draws at once for a giveaway that ended while the bot was down', async () => {
    const { deps, channel, giveaway } = build({ record: stored({ end_time: NOW - 1000 }) });
    await rebootGiveawayJobs(deps);
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE);
  });

  it('logs a failing row and continues with the guild', async () => {
    const { deps, giveaway, logger } = build({ record: stored({ end_time: NOW - 1000 }) });
    giveaway.deleteByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await rebootGiveawayJobs(deps);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('skips guilds without a database and rebuilds only the recovered guild', async () => {
    const { deps, giveaway } = build({ repos: false });
    await rebootGiveawayJobs(deps, GUILD);
    expect(giveaway.listAll).not.toHaveBeenCalled();
    const other = build({ guildIds: ['other'] });
    await rebootGiveawayJobs(other.deps, GUILD);
    expect(other.giveaway.listAll).toHaveBeenCalledTimes(1);
    for (const job of other.deps.jobMap.values()) job.cancel();
  });

  it('retries a failing read, then tells the debug channel the recovery failed', async () => {
    const debugSend = vi.fn(async (_payload: unknown) => undefined);
    const { deps, giveaway, logger } = build({
      debugChannel: { isSendable: () => true, send: debugSend },
    });
    giveaway.listAll.mockResolvedValue(err(failure()) as never);
    const done = rebootGiveawayJobs(deps);
    await vi.runAllTimersAsync();
    await done;
    expect(giveaway.listAll).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalled();
    expect(debugSend).toHaveBeenCalledTimes(1);
  });

  it('logs when the debug channel cannot be told, and stays quiet without one', async () => {
    const debugSend = vi.fn(async (_payload: unknown) => {
      throw new Error('missing access');
    });
    const noisy = build({ debugChannel: { isSendable: () => true, send: debugSend } });
    noisy.giveaway.listAll.mockResolvedValue(err(failure()) as never);
    const first = rebootGiveawayJobs(noisy.deps);
    await vi.runAllTimersAsync();
    await first;
    expect(noisy.logger.error).toHaveBeenCalledTimes(2);

    const mute = build({ debugChannel: { isSendable: () => false, send: debugSend } });
    mute.giveaway.listAll.mockResolvedValue(err(failure()) as never);
    debugSend.mockClear();
    const second = rebootGiveawayJobs(mute.deps);
    await vi.runAllTimersAsync();
    await second;
    expect(debugSend).not.toHaveBeenCalled();
  });
});
