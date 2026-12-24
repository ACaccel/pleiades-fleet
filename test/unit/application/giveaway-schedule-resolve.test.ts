/**
 * `scheduleGiveaway` channel resolution.
 *
 * The announcement is published in the channel `/giveaway create` was
 * invoked from, so the persisted `channel_id` may be a thread or a channel
 * that is not in `guild.channels.cache` after a restart. The reboot/end path
 * must fall back to an API fetch so the winner draw is not stranded; a
 * channel Discord reports deleted fails cleanly, and any other fetch failure
 * is reported as Discord being unavailable so the draw can be retried.
 */
import { describe, expect, it, vi } from 'vitest';

import { ok } from '../../../src/core/result';
import { scheduleGiveaway } from '../../../src/application/giveaway/giveaway';
import type { GiveawayDeps } from '../../../src/application/giveaway/giveaway';
import { echoTranslator } from '../../fixtures/runtime';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';

const GUILD_ID = 'guild-1';
const CHANNEL_ID = 'thread-99';
const MESSAGE_ID = 'msg-1';

const makeGiveawayDoc = () => ({
  channel_id: CHANNEL_ID,
  winner_num: 1,
  prize: 'A Prize',
  prize_owner_id: 'owner-1',
  message_id: MESSAGE_ID,
  end_time: 0,
  participants: [],
});

const makeRepos = () => ({
  giveaway: {
    findByMessageId: vi.fn().mockResolvedValue(ok(makeGiveawayDoc())),
    deleteByMessageId: vi.fn().mockResolvedValue(ok(true)),
  },
});

// A sendable channel; with no entrants the winner draw resolves to the
// no-participants branch without further mocking.
const makeChannel = () => ({
  isSendable: () => true,
  messages: {
    fetch: vi.fn().mockResolvedValue({
      embeds: [],
      edit: vi.fn().mockResolvedValue(undefined),
    }),
  },
  send: vi.fn().mockResolvedValue(undefined),
});

const makeDeps = (
  repos: ReturnType<typeof makeRepos>,
  channelsFetch: ReturnType<typeof vi.fn>,
): GiveawayDeps =>
  ({
    client: {
      // `guild.channels.cache.get` deliberately misses so the fetch
      // fallback is exercised.
      guilds: {
        cache: new Map([
          [
            GUILD_ID,
            { channels: { cache: { get: () => undefined } }, members: { cache: new Map() } },
          ],
        ]),
      },
      channels: { fetch: channelsFetch },
    },
    registry: {
      getRepos: () => repos,
      getChannel: () => undefined,
      getRole: () => undefined,
      listGuildIds: () => [],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    logger: { error: vi.fn(), warn: vi.fn() },
    translator: echoTranslator(),
  }) as unknown as GiveawayDeps;

describe('scheduleGiveaway channel resolution (thread / uncached channel)', () => {
  it('falls back to client.channels.fetch when the channel is not cached', async () => {
    const repos = makeRepos();
    const channel = makeChannel();
    const channelsFetch = vi.fn().mockResolvedValue(channel);

    const result = await scheduleGiveaway(makeDeps(repos, channelsFetch), GUILD_ID, MESSAGE_ID);

    expect(channelsFetch).toHaveBeenCalledWith(CHANNEL_ID);
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(repos.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE_ID);
    expect(result).toEqual({ status: 'completed' });
  });

  it('fails cleanly when Discord reports the channel deleted', async () => {
    const repos = makeRepos();
    const channelsFetch = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('Unknown Channel'), { code: 10003 }));

    const result = await scheduleGiveaway(makeDeps(repos, channelsFetch), GUILD_ID, MESSAGE_ID);

    expect(result).toEqual({ status: 'channel_not_found' });
    expect(repos.giveaway.deleteByMessageId).not.toHaveBeenCalled();
  });

  it('reports Discord unavailable when the fetch fails for another reason', async () => {
    const repos = makeRepos();
    const outage = Object.assign(new Error('Service Unavailable'), { status: 503 });
    const channelsFetch = vi.fn().mockRejectedValue(outage);

    const result = await scheduleGiveaway(makeDeps(repos, channelsFetch), GUILD_ID, MESSAGE_ID);

    expect(result).toEqual({ status: 'discord_unavailable', error: outage, endTime: 0 });
    expect(repos.giveaway.deleteByMessageId).not.toHaveBeenCalled();
  });
});
