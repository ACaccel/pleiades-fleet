import { ChannelType, PermissionFlagsBits, type Guild } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { spyLogger } from '../../fixtures/runtime';
import { collectChannels } from '../../../src/plugins/message-backup/internal/collect-channels';
import {
  discoverGuild,
  historyPermissionGap,
  isForbiddenDiscordError,
  isKnownDiscoveryGap,
  isPermissionGap,
  type DiscoveryAdapter,
  type DiscoveryLocation,
} from '../../../src/plugins/message-backup/flow/discovery';

const loc = (
  id: string,
  type = ChannelType.PublicThread,
  archivedAt?: string,
): DiscoveryLocation => ({ id, type, archivedAt });
function adapter(): DiscoveryAdapter {
  return {
    channels: vi.fn(async () => [loc('1', ChannelType.GuildText)]),
    active: vi.fn(async () => []),
    archived: vi.fn(async () => ({ locations: [], hasMore: false })),
  };
}

describe('complete guild discovery', () => {
  it('inventories voice/stage and all thread containers, but does not scan containers as messages', async () => {
    const api = adapter();
    api.channels = vi.fn(async () => [
      loc('1', ChannelType.GuildText),
      loc('2', ChannelType.GuildVoice),
      loc('3', ChannelType.GuildStageVoice),
      loc('4', ChannelType.GuildForum),
      loc('5', ChannelType.GuildMedia),
      loc('6', ChannelType.GuildAnnouncement),
      loc('7', ChannelType.GuildCategory),
      loc('8', ChannelType.GuildDirectory),
    ]);
    api.active = vi.fn(async () => [
      loc('9', ChannelType.PrivateThread),
      loc('10', ChannelType.AnnouncementThread),
    ]);
    const result = await discoverGuild(api);
    expect(result.complete).toBe(true);
    expect(result.messageLocations.map((item) => item.id)).toEqual(['1', '2', '3', '6', '9', '10']);
    expect(api.active).toHaveBeenCalledTimes(1);
    expect(api.archived).toHaveBeenCalledTimes(5);
  });
  it('uses timestamp archives and thread-id cursors for joined-private fallback', async () => {
    const api = adapter();
    const archived = vi.fn(async (_id: string, pass: string, before?: string) => {
      if (pass === 'private') throw new Error('403');
      if (pass === 'public')
        return before === undefined
          ? {
              locations: [loc('40', ChannelType.PublicThread, '2025-01-01T00:00:00.000Z')],
              hasMore: true,
            }
          : { locations: [], hasMore: false };
      return before === undefined
        ? {
            locations: [loc('30', ChannelType.PrivateThread), loc('20', ChannelType.PrivateThread)],
            hasMore: true,
          }
        : { locations: [loc('10', ChannelType.PrivateThread)], hasMore: false };
    });
    api.archived = archived;
    const result = await discoverGuild(api);
    expect(archived).toHaveBeenCalledWith('1', 'public', '2025-01-01T00:00:00.000Z');
    expect(archived).toHaveBeenCalledWith('1', 'joined-private', '20');
    expect(result.complete).toBe(false);
    expect(result.gaps).toEqual([{ pass: 'private', channelId: '1', reason: 'Error: 403' }]);
    expect(result.messageLocations.map((item) => item.id)).toEqual(['1', '40', '30', '20', '10']);
  });
  it('isolates active/public failures from successful siblings and preserves previous pages', async () => {
    const api = adapter();
    api.active = vi.fn(async () => {
      throw new Error('active denied');
    });
    api.archived = vi.fn(async (_parent, pass, before) => {
      if (pass === 'private')
        return { locations: [loc('8', ChannelType.PrivateThread)], hasMore: false };
      if (before !== undefined) throw new Error('next failed');
      return { locations: [loc('7', ChannelType.PublicThread, '2025-01-01')], hasMore: true };
    });
    const result = await discoverGuild(api);
    expect(result.messageLocations.map((item) => item.id)).toEqual(['1', '7', '8']);
    expect(result.gaps.map((gap) => gap.pass)).toEqual(['active', 'public']);
  });
  it.each(['repeated', 'empty'])('detects %s continuing pages without looping', async (kind) => {
    const api = adapter();
    api.archived = vi.fn(async (_parent, pass) =>
      pass === 'private'
        ? { locations: [], hasMore: false }
        : {
            locations: kind === 'empty' ? [] : [loc('2', ChannelType.PublicThread, '2025-01-01')],
            hasMore: true,
          },
    );
    const result = await discoverGuild(api);
    expect(result.gaps[0]?.reason).toContain('cursor-stalled');
    expect(api.archived).toHaveBeenCalledTimes(kind === 'empty' ? 2 : 3);
  });
  it('deduplicates moved threads and reports unknown raw types', async () => {
    const api = adapter();
    api.channels = vi.fn(async () => [loc('1', ChannelType.GuildText), { id: '99', type: 999 }]);
    api.active = vi.fn(async () => [loc('2')]);
    api.archived = vi.fn(async () => ({ locations: [loc('2')], hasMore: false }));
    const result = await discoverGuild(api);
    expect(result.messageLocations.filter((item) => item.id === '2')).toHaveLength(1);
    expect(result.gaps).toContainEqual({
      pass: 'channels',
      channelId: '99',
      reason: 'unsupported-channel-type:999',
    });
  });
  it('flags forbidden archived-thread listings so they classify as known gaps', async () => {
    const api = adapter();
    api.archived = vi.fn(async (_id: string, pass: string) => {
      if (pass === 'private') throw Object.assign(new Error('Missing Access'), { code: 50001 });
      return { locations: [], hasMore: false };
    });
    const result = await discoverGuild(api);
    expect(result.gaps).toEqual([
      { pass: 'private', channelId: '1', reason: 'Error: Missing Access', forbidden: true },
    ]);
    expect(isKnownDiscoveryGap(result.gaps[0]!)).toBe(true);
  });
  it.each([
    [{ pass: 'history', channelId: '1', reason: 'missing-view-channel' }, true],
    [{ pass: 'history', channelId: '1', reason: 'missing-read-message-history' }, true],
    [{ pass: 'history', channelId: '1', reason: 'missing-connect' }, true],
    [{ pass: 'history', channelId: '1', reason: 'bot-member-unavailable' }, false],
    [{ pass: 'history', channelId: '1', reason: 'message-channel-not-materialized' }, false],
    [{ pass: 'channels', channelId: '1', reason: 'unsupported-channel-type:999' }, true],
    [{ pass: 'channels', reason: 'sdk-inventory:Error: offline' }, false],
    [{ pass: 'channels', reason: 'archive-discovery-cancelled' }, false],
    [{ pass: 'active', reason: 'Error: 403', forbidden: true }, false],
    [{ pass: 'private', channelId: '1', reason: 'Error: 403', forbidden: true }, true],
    [{ pass: 'public', channelId: '1', reason: 'Error: 403', forbidden: true }, true],
    [{ pass: 'joined-private', channelId: '1', reason: 'Error: 403', forbidden: true }, true],
    [{ pass: 'private', channelId: '1', reason: 'Error: timeout' }, false],
    [{ pass: 'public', channelId: '1', reason: 'archive-cursor-stalled' }, false],
  ] as const)('classifies discovery gap %o as known=%s', (gap, known) => {
    expect(isKnownDiscoveryGap(gap)).toBe(known);
  });
  it('recognizes Discord access denials and known coverage reasons', () => {
    expect(isForbiddenDiscordError({ code: 50001 })).toBe(true);
    expect(isForbiddenDiscordError({ code: 50013 })).toBe(true);
    expect(isForbiddenDiscordError({ code: 10003, status: 404 })).toBe(false);
    expect(isForbiddenDiscordError({ code: 123, status: 403 })).toBe(true);
    // HTTP-only 403s and non-numeric codes are not Discord API denials.
    expect(isForbiddenDiscordError({ status: 403 })).toBe(false);
    expect(isForbiddenDiscordError({ code: '50001', status: 403 })).toBe(false);
    expect(isForbiddenDiscordError(new Error('403'))).toBe(false);
    expect(isForbiddenDiscordError(null)).toBe(false);
    expect(isPermissionGap('missing-view-channel')).toBe(true);
    expect(isPermissionGap('missing-connect')).toBe(true);
    expect(isPermissionGap('bot-member-unavailable')).toBe(false);
  });
  it('checks history and Connect permissions independently', () => {
    const channel = {
      guild: { members: { me: {} } },
      type: ChannelType.GuildVoice,
      permissionsFor: () => ({
        has: (permission: bigint) => permission !== PermissionFlagsBits.Connect,
      }),
    };
    expect(historyPermissionGap(channel as any)).toBe('missing-connect');
    channel.permissionsFor = () => ({
      has: (permission: bigint) => permission !== PermissionFlagsBits.ReadMessageHistory,
    });
    expect(historyPermissionGap(channel as any)).toBe('missing-read-message-history');
  });
  it('collector uses only fresh SDK inventory when every channel materializes', async () => {
    const channel = { id: '1', type: ChannelType.GuildVoice, messages: {} };
    const channels = {
      cache: new Map([['1', channel]]),
      fetch: vi.fn(async () => new Map([['1', channel]])),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const get = vi.fn();
    const guild = { id: 'guild', channels, client: { rest: { get } } } as unknown as Guild;
    const logger = spyLogger();
    const result = await collectChannels(guild, logger);
    expect(result.complete).toBe(true);
    expect(result.channels.map((item) => item.id)).toEqual(['1']);
    expect(channels.fetch).toHaveBeenCalledTimes(1);
    expect(channels.fetchActiveThreads).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
  });

  it('collector stops before discovery when its job is already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const channels = { fetch: vi.fn(), fetchActiveThreads: vi.fn() };
    const guild = { id: 'guild', channels } as unknown as Guild;
    const logger = spyLogger();
    const result = await collectChannels(guild, logger, { signal: controller.signal });
    expect(result.complete).toBe(false);
    expect(result.gaps[0]?.reason).toContain('cancelled');
    expect(channels.fetch).not.toHaveBeenCalled();
    expect(channels.fetchActiveThreads).not.toHaveBeenCalled();
  });

  it('collector checks cancellation before admitting the next archived page', async () => {
    const controller = new AbortController();
    const archived = vi.fn(async () => {
      controller.abort();
      return { threads: new Map(), hasMore: true };
    });
    const parent = {
      id: '1',
      type: ChannelType.GuildText,
      messages: {},
      threads: { fetchArchived: archived },
    };
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(async () => new Map([['1', parent]])),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const guild = { id: 'guild', channels } as unknown as Guild;
    const logger = spyLogger();
    const result = await collectChannels(guild, logger, { signal: controller.signal });
    expect(result.complete).toBe(false);
    expect(archived).toHaveBeenCalledTimes(1);
    expect(result.gaps[0]?.reason).toContain('cancelled');
  });

  it('collector uses one guild-active request and flags SDK-omitted raw types', async () => {
    const parent = {
      id: '1',
      type: ChannelType.GuildText,
      messages: { fetch: vi.fn() },
      threads: { fetchArchived: vi.fn(async () => ({ threads: new Map(), hasMore: false })) },
    };
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(
        async () =>
          new Map([
            ['1', parent],
            ['3', null],
          ]),
      ),
      fetchActiveThreads: vi.fn(async () => ({
        threads: new Map([
          ['2', { id: '2', type: ChannelType.PublicThread, messages: { fetch: vi.fn() } }],
        ]),
      })),
    };
    const guild = {
      id: 'guild',
      channels,
      client: {
        rest: {
          get: vi.fn(async () => [
            { id: '1', type: ChannelType.GuildText },
            { id: '3', type: 999 },
          ]),
        },
      },
    } as unknown as Guild;
    const logger = spyLogger();
    const result = await collectChannels(guild, logger);
    expect(result.channels.map((channel) => channel.id)).toEqual(['1', '2']);
    expect(channels.fetchActiveThreads).toHaveBeenCalledTimes(1);
    expect(guild.client.rest.get).toHaveBeenCalledTimes(1);
    expect(result.complete).toBe(false);
    expect(result.liveChannelIds.has('3')).toBe(true);
  });
});

describe('collectChannels inventory fallbacks and history access', () => {
  const textChannel = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: ChannelType.GuildText,
    name: `name-${id}`,
    messages: { fetch: vi.fn() },
    threads: { fetchArchived: vi.fn(async () => ({ threads: new Map(), hasMore: false })) },
    ...extra,
  });
  const guildOf = (channels: Record<string, unknown>, rest: unknown = { get: vi.fn() }) =>
    ({ id: 'guild', channels, client: { rest } }) as unknown as Guild;

  it('falls back to the raw inventory when the SDK listing fails and reports both', async () => {
    const parent = textChannel('1');
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(async () => Promise.reject(new Error('sdk down'))),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const get = vi.fn(async () => [{ id: '1', type: ChannelType.GuildText, name: 'raw-name' }]);
    const result = await collectChannels(guildOf(channels, { get }), spyLogger());
    expect(result.gaps).toContainEqual({
      pass: 'channels',
      reason: 'sdk-inventory:Error: sdk down',
    });
    expect(get).toHaveBeenCalledOnce();
    expect(result.channels.map((channel) => channel.id)).toEqual(['1']);
    expect(result.locations[0]).toMatchObject({ id: '1', name: 'raw-name', source: parent });
  });

  it('reports a raw inventory that cannot be read and keeps what the SDK listed', async () => {
    const parent = textChannel('1');
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(
        async () =>
          new Map<string, unknown>([
            ['1', parent],
            ['9', null],
          ]),
      ),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const get = vi.fn(async () => Promise.reject(new Error('rest down')));
    const result = await collectChannels(guildOf(channels, { get }), spyLogger());
    expect(result.gaps).toContainEqual({
      pass: 'channels',
      reason: 'raw-inventory:Error: rest down',
    });
    expect(result.channels.map((channel) => channel.id)).toEqual(['1']);
    expect(result.complete).toBe(false);
  });

  it('reports a channel only the raw inventory knows as not materialized', async () => {
    const channels = {
      cache: new Map(),
      fetch: vi.fn(async () => Promise.reject(new Error('sdk down'))),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const get = vi.fn(async () => [{ id: '5', type: ChannelType.GuildText, parent_id: '2' }]);
    const logger = spyLogger();
    const result = await collectChannels(guildOf(channels, { get }), logger);
    expect(result.channels).toEqual([]);
    expect(result.gaps).toContainEqual({
      pass: 'history',
      channelId: '5',
      reason: 'message-channel-not-materialized',
    });
    expect(logger.error).toHaveBeenCalled();
  });

  it('skips a channel the bot cannot read and reports why', async () => {
    const hidden = textChannel('1', {
      guild: { members: { me: {} } },
      permissionsFor: () => ({ has: () => false }),
    });
    const waiting = textChannel('2', { guild: { members: { me: null } } });
    const channels = {
      cache: new Map([
        ['1', hidden],
        ['2', waiting],
      ]),
      fetch: vi.fn(
        async () =>
          new Map([
            ['1', hidden],
            ['2', waiting],
          ]),
      ),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const result = await collectChannels(guildOf(channels), spyLogger());
    expect(result.channels).toEqual([]);
    expect(result.gaps).toEqual(
      expect.arrayContaining([
        { pass: 'history', channelId: '1', reason: 'missing-view-channel' },
        { pass: 'history', channelId: '2', reason: 'bot-member-unavailable' },
      ]),
    );
  });

  it('reports an archived listing for a parent the SDK has not materialized', async () => {
    const parent = textChannel('1');
    const channels = {
      cache: new Map(),
      fetch: vi.fn(async () => new Map([['1', parent]])),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const result = await collectChannels(guildOf(channels), spyLogger());
    expect(result.gaps).toContainEqual({
      pass: 'public',
      channelId: '1',
      reason: 'Error: thread-parent-not-materialized',
    });
  });

  it('asks for public, all private and joined private archives with their own paging options', async () => {
    const fetchArchived = vi.fn(
      async (query: { type: string; before?: Date | string; fetchAll: boolean }) => {
        if (query.type === 'private' && query.fetchAll) throw new Error('403');
        return {
          threads: new Map([['77', { id: '77', type: ChannelType.PrivateThread, messages: {} }]]),
          hasMore: undefined,
        };
      },
    );
    const parent = textChannel('1', { threads: { fetchArchived } });
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(async () => new Map([['1', parent]])),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    await collectChannels(guildOf(channels), spyLogger());
    expect(fetchArchived).toHaveBeenCalledWith({ type: 'public', fetchAll: false, limit: 100 });
    expect(fetchArchived).toHaveBeenCalledWith({ type: 'private', fetchAll: true, limit: 100 });
    expect(fetchArchived).toHaveBeenCalledWith({ type: 'private', fetchAll: false, limit: 100 });
  });

  it('continues archived listings before the oldest thread seen so far', async () => {
    const thread = (id: string, archivedAt?: Date) => ({
      id,
      type: ChannelType.PublicThread,
      messages: {},
      ...(archivedAt === undefined ? {} : { archivedAt }),
    });
    const fetchArchived = vi.fn(
      async (query: { type: string; fetchAll: boolean; before?: Date | string }) => {
        if (query.type === 'private' && query.fetchAll) throw new Error('403');
        if (query.before !== undefined) return { threads: new Map(), hasMore: false };
        return query.type === 'public'
          ? {
              threads: new Map([['a', thread('a', new Date('2026-01-02T00:00:00.000Z'))]]),
              hasMore: true,
            }
          : {
              threads: new Map([
                ['66', thread('66')],
                ['77', thread('77')],
              ]),
              hasMore: true,
            };
      },
    );
    const parent = textChannel('1', { threads: { fetchArchived } });
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(async () => new Map([['1', parent]])),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    await collectChannels(guildOf(channels), spyLogger());
    expect(fetchArchived).toHaveBeenCalledWith({
      type: 'public',
      fetchAll: false,
      limit: 100,
      before: new Date('2026-01-02T00:00:00.000Z'),
    });
    expect(fetchArchived).toHaveBeenCalledWith({
      type: 'private',
      fetchAll: false,
      limit: 100,
      before: '66',
    });
  });

  it('runs every inventory request through the supplied scheduler', async () => {
    const parent = textChannel('1');
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(async () => new Map([['1', parent]])),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const keys: string[] = [];
    const request = async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
      keys.push(key);
      return operation();
    };
    await collectChannels(guildOf(channels), spyLogger(), { request });
    expect(keys).toEqual(
      expect.arrayContaining([
        'discovery:guild:sdk-channels',
        'discovery:guild:active',
        'discovery:1:public:',
        'discovery:1:private:',
      ]),
    );
  });

  it('treats a read that finishes after cancellation as cancelled', async () => {
    const controller = new AbortController();
    const parent = textChannel('1');
    const channels = {
      cache: new Map([['1', parent]]),
      fetch: vi.fn(async () => {
        controller.abort();
        return new Map([['1', parent]]);
      }),
      fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })),
    };
    const result = await collectChannels(guildOf(channels), spyLogger(), {
      signal: controller.signal,
    });
    expect(result.complete).toBe(false);
    expect(result.gaps.some((gap) => gap.reason.includes('archive-discovery-cancelled'))).toBe(
      true,
    );
  });
});
