/**
 * Venue lookups for vote judgement: only Discord's deletion codes make a
 * guild or channel gone; every other failure is unavailable, so the vote
 * can be judged later.
 */
import { describe, expect, it, vi } from 'vitest';

import { resolveThreadVoteVenue } from '../../../../src/application/moderation-vote/thread-vote';
import { resolveTimeoutVoteVenue } from '../../../../src/application/moderation-vote/timeout-vote';
import {
  channelLookupFailure,
  resolveVoteGuild,
} from '../../../../src/application/moderation-vote/venue';

const coded = (code: number) => Object.assign(new Error('Discord error'), { code });
const outage = () => Object.assign(new Error('Internal Server Error'), { status: 500 });

const clientWith = (options: {
  cachedGuild?: unknown;
  fetchGuild?: ReturnType<typeof vi.fn>;
  cachedChannel?: unknown;
  fetchChannel?: ReturnType<typeof vi.fn>;
}) =>
  ({
    client: {
      guilds: {
        cache: new Map(options.cachedGuild === undefined ? [] : [['g1', options.cachedGuild]]),
        fetch: options.fetchGuild ?? vi.fn(),
      },
      channels: {
        cache: new Map(options.cachedChannel === undefined ? [] : [['c1', options.cachedChannel]]),
        fetch: options.fetchChannel ?? vi.fn(),
      },
    },
  }) as never;

describe('resolveVoteGuild', () => {
  it('finds a cached or fetched guild', async () => {
    const guild = { id: 'g1' };
    expect(await resolveVoteGuild(clientWith({ cachedGuild: guild }), 'g1')).toEqual({
      status: 'found',
      value: guild,
    });
    const fetchGuild = vi.fn(async () => guild);
    expect(await resolveVoteGuild(clientWith({ fetchGuild }), 'g1')).toEqual({
      status: 'found',
      value: guild,
    });
  });

  it('is gone only for Unknown Guild and unavailable otherwise', async () => {
    expect(
      await resolveVoteGuild(
        clientWith({ fetchGuild: vi.fn().mockRejectedValue(coded(10004)) }),
        'g1',
      ),
    ).toEqual({ status: 'gone' });
    const error = outage();
    expect(
      await resolveVoteGuild(clientWith({ fetchGuild: vi.fn().mockRejectedValue(error) }), 'g1'),
    ).toEqual({ status: 'unavailable', error });
  });
});

describe('channelLookupFailure', () => {
  it('is gone for Unknown Channel and unavailable for Missing Access', () => {
    expect(channelLookupFailure(coded(10003))).toEqual({ status: 'gone' });
    const missingAccess = coded(50001);
    expect(channelLookupFailure(missingAccess)).toEqual({
      status: 'unavailable',
      error: missingAccess,
    });
  });
});

describe('vote venues', () => {
  const vote = { guildId: 'g1', channelId: 'c1' };

  it('returns the thread of a thread vote, and gone for a channel that is not a thread', async () => {
    const thread = { isThread: () => true };
    const guild = { channels: { fetch: vi.fn(async () => thread) } };
    expect(await resolveThreadVoteVenue(clientWith({ cachedGuild: guild }), vote)).toEqual({
      status: 'found',
      value: { kind: 'thread_ban', guild, channel: thread },
    });
    expect(guild.channels.fetch).toHaveBeenCalledWith('c1', { force: true });

    const text = { channels: { fetch: vi.fn(async () => ({ isThread: () => false })) } };
    expect(await resolveThreadVoteVenue(clientWith({ cachedGuild: text }), vote)).toEqual({
      status: 'gone',
    });
  });

  it('reports a failed thread fetch as unavailable', async () => {
    const error = outage();
    const guild = { channels: { fetch: vi.fn().mockRejectedValue(error) } };
    expect(await resolveThreadVoteVenue(clientWith({ cachedGuild: guild }), vote)).toEqual({
      status: 'unavailable',
      error,
    });
  });

  it('returns the channel of a timeout vote, and gone for one that cannot hold messages', async () => {
    const guild = { id: 'g1' };
    const channel = { isSendable: () => true };
    expect(
      await resolveTimeoutVoteVenue(
        clientWith({ cachedGuild: guild, cachedChannel: channel }),
        vote,
      ),
    ).toEqual({ status: 'found', value: { kind: 'timeout', guild, channel } });

    const fetchChannel = vi.fn(async () => ({ isSendable: () => false }));
    expect(
      await resolveTimeoutVoteVenue(clientWith({ cachedGuild: guild, fetchChannel }), vote),
    ).toEqual({ status: 'gone' });
  });

  it('reports a failed channel fetch as unavailable and a deleted one as gone', async () => {
    const guild = { id: 'g1' };
    const error = outage();
    expect(
      await resolveTimeoutVoteVenue(
        clientWith({ cachedGuild: guild, fetchChannel: vi.fn().mockRejectedValue(error) }),
        vote,
      ),
    ).toEqual({ status: 'unavailable', error });
    expect(
      await resolveTimeoutVoteVenue(
        clientWith({ cachedGuild: guild, fetchChannel: vi.fn().mockRejectedValue(coded(10003)) }),
        vote,
      ),
    ).toEqual({ status: 'gone' });
  });
});
