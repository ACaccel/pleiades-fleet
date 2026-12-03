import { ChannelType, Routes, type Guild, type GuildBasedChannel } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import type { ArchiveChannel } from '../../../src/core/archive/types';
import type {
  DiscoveryGap,
  DiscoveryLocation,
} from '../../../src/plugins/message-backup/flow/discovery';
import {
  ChannelLocator,
  everyoneCanView,
} from '../../../src/plugins/message-backup/runtime/channel-location';
import {
  inventoriedChannel,
  pageStatistics,
  revalidatedChannel,
} from '../../../src/plugins/message-backup/runtime/scan-records';
import type { HistoryPageResult } from '../../../src/plugins/message-backup/runtime/ingestor';
import { ArchiveSerialWriter } from '../../../src/plugins/message-backup/runtime/serial-writer';
import { spyLogger } from '../../fixtures/runtime';

const everyoneRole = { id: 'everyone' };
const guildOf = (channels: Record<string, unknown> = {}) =>
  ({
    id: 'guild-1',
    roles: { everyone: everyoneRole },
    channels: { cache: new Map(Object.entries(channels)) },
  }) as never;

interface FakeChannel {
  readonly id?: string;
  readonly type: ChannelType;
  readonly name?: string;
  readonly parentId?: string | null;
  readonly parent?: unknown;
  readonly canView?: boolean | null;
}

const channelOf = (spec: FakeChannel): GuildBasedChannel => {
  const thread = [
    ChannelType.PublicThread,
    ChannelType.PrivateThread,
    ChannelType.AnnouncementThread,
  ].includes(spec.type);
  return {
    id: spec.id ?? 'c',
    type: spec.type,
    name: spec.name ?? 'name',
    parentId: spec.parentId ?? null,
    parent: spec.parent ?? null,
    guild: guildOf(),
    isThread: () => thread,
    isDMBased: () => false,
    permissionsFor: (role: unknown) => {
      expect(role).toBe(everyoneRole);
      return spec.canView === null ? null : { has: () => spec.canView ?? true };
    },
  } as never;
};

describe('everyoneCanView', () => {
  it('cannot tell without a channel', () => {
    expect(everyoneCanView(undefined)).toBeUndefined();
  });

  it('asks the permission overwrites of an ordinary channel', () => {
    expect(everyoneCanView(channelOf({ type: ChannelType.GuildText, canView: true }))).toBe(true);
    expect(everyoneCanView(channelOf({ type: ChannelType.GuildText, canView: false }))).toBe(false);
    expect(
      everyoneCanView(channelOf({ type: ChannelType.GuildText, canView: null })),
    ).toBeUndefined();
  });

  it('treats a private thread as hidden and other threads as their parent', () => {
    const parent = channelOf({ type: ChannelType.GuildText, canView: false });
    expect(everyoneCanView(channelOf({ type: ChannelType.PrivateThread, canView: true }))).toBe(
      false,
    );
    expect(everyoneCanView(channelOf({ type: ChannelType.PublicThread, parent }))).toBe(false);
    const open = channelOf({ type: ChannelType.GuildText, canView: true });
    expect(everyoneCanView(channelOf({ type: ChannelType.AnnouncementThread, parent: open }))).toBe(
      true,
    );
    expect(everyoneCanView(channelOf({ type: ChannelType.PublicThread }))).toBeUndefined();
  });
});

const location = (overrides: Partial<DiscoveryLocation> = {}): DiscoveryLocation => ({
  id: 'c1',
  type: ChannelType.GuildText,
  ...overrides,
});

describe('inventoriedChannel', () => {
  const now = 1_700_000_000_000;

  it('records a readable channel with the parent Discord reports and drops stale checkpoints', () => {
    vi.useFakeTimers({ now });
    try {
      const previous = {
        channelId: 'c1',
        name: 'old-name',
        parentId: 'old-parent',
        checkpoints: { history: { done: true } },
        observedAt: 1,
        access: 'denied',
      } as unknown as ArchiveChannel;
      const record = inventoriedChannel(
        previous,
        location({ name: 'new-name', parentId: 'cat' }),
        [],
        true,
        true,
        'run-1',
      );
      expect(record).toMatchObject({
        channelId: 'c1',
        name: 'new-name',
        type: ChannelType.GuildText,
        parentId: 'cat',
        observedAt: now,
        everyoneCanView: true,
        access: 'readable',
        discovery: {
          runId: 'run-1',
          gaps: [],
          verifiedAt: now,
          scope: 'accessible-inventory',
        },
      });
      expect(record).not.toHaveProperty('checkpoints');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the previous name, leaves visibility unknown and marks joined private scans', () => {
    const previous = {
      channelId: 'c1',
      name: 'kept',
      observedAt: 1,
      access: 'unknown',
    } as ArchiveChannel;
    const record = inventoriedChannel(
      previous,
      location({ passes: ['joined-private'] }),
      [],
      true,
      undefined,
      'run-1',
    );
    expect(record.name).toBe('kept');
    expect(record).not.toHaveProperty('everyoneCanView');
    expect(record.discovery).toMatchObject({ passes: ['joined-private'], scope: 'joined-private' });
  });

  it('omits the name when nobody knows one', () => {
    const record = inventoriedChannel(undefined, location(), [], true, undefined, 'run-1');
    expect(record).not.toHaveProperty('name');
  });

  it('classifies an unreadable channel from the gaps that name it or every channel', () => {
    const gaps: DiscoveryGap[] = [
      { pass: 'public', channelId: 'other', reason: 'missing-access' },
      { pass: 'public', channelId: 'c1', reason: 'http-500' },
      { pass: 'private', reason: 'http-403' },
    ];
    const denied = inventoriedChannel(undefined, location(), gaps, false, undefined, 'r');
    expect(denied.access).toBe('denied');
    expect(denied.discovery?.gaps).toEqual(['public:http-500', 'private:http-403']);
    const unknown = inventoriedChannel(
      undefined,
      location(),
      [{ pass: 'public', channelId: 'c1', reason: 'timeout' }],
      false,
      undefined,
      'r',
    );
    expect(unknown.access).toBe('unknown');
    const missing = inventoriedChannel(
      undefined,
      location(),
      [{ pass: 'public', channelId: 'c1', reason: 'missing-permission' }],
      false,
      undefined,
      'r',
    );
    expect(missing.access).toBe('denied');
  });
});

describe('revalidatedChannel', () => {
  const previous = {
    channelId: 'c1',
    name: 'old',
    type: ChannelType.GuildText,
    parentId: 'old-parent',
    checkpoints: { history: {} },
    observedAt: 1,
    access: 'readable',
  } as unknown as ArchiveChannel;

  it('takes name, type and parent from the fetched channel', () => {
    const channel = channelOf({
      type: ChannelType.GuildAnnouncement,
      name: 'news',
      parentId: 'cat',
      canView: true,
    });
    const record = revalidatedChannel(previous, 'c1', 'readable', channel, undefined, 'run');
    expect(record).toMatchObject({
      name: 'news',
      type: ChannelType.GuildAnnouncement,
      parentId: 'cat',
      everyoneCanView: true,
      discovery: { runId: 'run', gaps: [] },
    });
    expect(record).not.toHaveProperty('checkpoints');
  });

  it('keeps what it knew for a channel that can no longer be fetched', () => {
    const record = revalidatedChannel(previous, 'c1', 'denied', undefined, 'discord-50001', 'run');
    expect(record).toMatchObject({
      name: 'old',
      type: ChannelType.GuildText,
      parentId: 'old-parent',
      access: 'denied',
      discovery: { gaps: ['discord-50001'] },
    });
    expect(record).not.toHaveProperty('everyoneCanView');
  });

  it('records no gap for a deleted channel and nothing for an unknown one', () => {
    const deleted = revalidatedChannel(
      previous,
      'c1',
      'deleted',
      undefined,
      'discord-10003',
      'run',
    );
    expect(deleted.discovery?.gaps).toEqual([]);
    const blank = revalidatedChannel(undefined, 'c9', 'unknown', undefined, undefined, 'run');
    expect(blank).not.toHaveProperty('name');
    expect(blank).not.toHaveProperty('type');
    expect(blank.parentId).toBeUndefined();
  });

  it('clears the parent when the fetched channel has none', () => {
    const channel = channelOf({ type: ChannelType.GuildText, parentId: null });
    expect(
      revalidatedChannel(previous, 'c1', 'readable', channel, undefined, 'r').parentId,
    ).toBeUndefined();
  });
});

describe('pageStatistics', () => {
  const page = (overrides: Partial<HistoryPageResult> = {}): HistoryPageResult => ({
    admitted: [true, false, true],
    counts: { inserted: 1, updated: 2, unchanged: 3, durable: 4 },
    reactions: 5,
    staleReactions: 6,
    ...overrides,
  });

  it('starts from zero without a previous total', () => {
    expect(pageStatistics(undefined, page(), 2)).toEqual({
      messages: {
        fetched: 0,
        scanned: 3,
        admitted: 2,
        excluded: 1,
        inserted: 1,
        updated: 2,
        unchanged: 3,
        durable: 4,
      },
      reactions: 5,
      staleReactions: 6,
    });
  });

  it('adds to the previous total and never reports a negative exclusion', () => {
    const first = pageStatistics(undefined, page(), 2);
    const second = pageStatistics(first, page({ admitted: [true] }), 3);
    expect(second.messages).toMatchObject({ scanned: 4, admitted: 5, excluded: 1, durable: 8 });
    expect(second).toMatchObject({ reactions: 10, staleReactions: 12 });
  });
});

describe('ChannelLocator', () => {
  const buildLocator = (cache = new Map<string, unknown>()) => {
    const rest = { get: vi.fn() };
    const logger = spyLogger();
    const scheduler = {
      run: vi.fn(async (_key: string, _lane: string, work: () => Promise<unknown>) => work()),
    };
    const ctx = {
      scheduler,
      options: { client: { channels: { cache }, rest }, logger },
    } as never;
    const channels = {
      channelParent: vi.fn(async (_id: string): Promise<{ parentId?: string } | null> => null),
      listChannelIds: vi.fn(async () => ['known']),
      recordChannel: vi.fn(async () => undefined),
    };
    const signal = new AbortController();
    const state = {
      conn: { guildId: 'guild-1' },
      repos: { channels },
      signal,
      writer: new ArchiveSerialWriter(4),
      storage: {
        withReservation: async (
          _bytes: number,
          _foreground: boolean,
          work: () => Promise<unknown>,
        ) => work(),
      },
    } as never;
    return { locator: new ChannelLocator(ctx), rest, logger, scheduler, channels, state, signal };
  };

  describe('channelHint', () => {
    it('describes a cached guild channel', () => {
      const cache = new Map([
        [
          'c1',
          channelOf({
            type: ChannelType.GuildText,
            name: 'general',
            parentId: 'cat',
            canView: false,
          }),
        ],
      ]);
      expect(buildLocator(cache).locator.channelHint('c1')).toEqual({
        name: 'general',
        type: ChannelType.GuildText,
        parentId: 'cat',
        everyoneCanView: false,
      });
    });

    it('leaves out an unknown parent and unknown visibility', () => {
      const cache = new Map([
        ['c1', channelOf({ type: ChannelType.GuildText, name: 'top', canView: null })],
      ]);
      expect(buildLocator(cache).locator.channelHint('c1')).toEqual({
        name: 'top',
        type: ChannelType.GuildText,
      });
    });

    it('knows nothing about uncached or direct-message channels', () => {
      const dm = { isDMBased: () => true };
      const { locator } = buildLocator(new Map([['dm', dm]]));
      expect(locator.channelHint('dm')).toBeUndefined();
      expect(locator.channelHint('missing')).toBeUndefined();
    });
  });

  describe('channelLocation', () => {
    it('uses the captured details first, with or without a parent', async () => {
      const { locator, state, channels } = buildLocator();
      expect(await locator.channelLocation(state, 'c1', { parentId: 'cat' }, true)).toEqual({
        guildId: 'guild-1',
        parentId: 'cat',
      });
      expect(await locator.channelLocation(state, 'c1', { name: 'x' }, true)).toEqual({
        guildId: 'guild-1',
      });
      expect(channels.channelParent).not.toHaveBeenCalled();
    });

    it('falls back to the client cache, then to the stored channel record', async () => {
      const cache = new Map([
        ['cached', channelOf({ type: ChannelType.GuildText, parentId: 'cat' })],
      ]);
      const { locator, state, channels } = buildLocator(cache);
      expect(await locator.channelLocation(state, 'cached', undefined, false)).toEqual({
        guildId: 'guild-1',
        parentId: 'cat',
      });
      channels.channelParent.mockResolvedValueOnce({ parentId: 'stored-parent' });
      expect(await locator.channelLocation(state, 'stored', undefined, true)).toEqual({
        guildId: 'guild-1',
        parentId: 'stored-parent',
      });
    });

    it('does not ask Discord when the parent is not needed', async () => {
      const { locator, state, rest } = buildLocator();
      expect(await locator.channelLocation(state, 'c9', undefined, false)).toEqual({
        guildId: 'guild-1',
      });
      expect(rest.get).not.toHaveBeenCalled();
    });

    it('asks Discord for the parent of an unknown channel that needs one', async () => {
      const { locator, state, rest, scheduler, signal } = buildLocator();
      rest.get.mockResolvedValue({ id: 'c9', parent_id: 'cat-9' });
      expect(await locator.channelLocation(state, 'c9', undefined, true)).toEqual({
        guildId: 'guild-1',
        parentId: 'cat-9',
      });
      expect(rest.get).toHaveBeenCalledWith(Routes.channel('c9'), { signal: signal.signal });
      expect(scheduler.run.mock.calls[0]![0]).toBe('channel:c9');
    });

    it.each([
      ['a channel without a parent', { id: 'c9' }],
      ['a non-string parent', { id: 'c9', parent_id: 5 }],
      ['a non-object answer', 'nope'],
    ])('treats %s as having no parent', async (_name, answer) => {
      const { locator, state, rest } = buildLocator();
      rest.get.mockResolvedValue(answer);
      expect(await locator.channelLocation(state, 'c9', undefined, true)).toEqual({
        guildId: 'guild-1',
      });
    });

    it('warns and matches no parent rule when Discord cannot be asked', async () => {
      const { locator, state, rest, logger } = buildLocator();
      const failure = Object.assign(new Error('Missing Access'), { code: 50001 });
      rest.get.mockRejectedValue(failure);
      expect(await locator.channelLocation(state, 'c9', undefined, true)).toEqual({
        guildId: 'guild-1',
      });
      expect(logger.warn).toHaveBeenCalledWith(
        { guildId: 'guild-1', channelId: 'c9', err: failure },
        expect.stringContaining('parent unknown'),
      );
    });

    it('rethrows programmer errors and shutdowns instead of hiding them', async () => {
      const first = buildLocator();
      first.rest.get.mockRejectedValue(new TypeError('x is not a function'));
      await expect(
        first.locator.channelLocation(first.state, 'c9', undefined, true),
      ).rejects.toThrow('x is not a function');
      const second = buildLocator();
      second.rest.get.mockRejectedValue(new Error('aborted'));
      second.signal.abort();
      await expect(
        second.locator.channelLocation(second.state, 'c9', undefined, true),
      ).rejects.toThrow('aborted');
    });
  });

  describe('registerChannel', () => {
    it('records an unknown channel once and remembers it', async () => {
      const { locator, state, channels } = buildLocator();
      await locator.registerChannel(state, 'new', { name: 'fresh', parentId: 'cat' });
      await locator.registerChannel(state, 'new', { name: 'fresh' });
      expect(channels.listChannelIds).toHaveBeenCalledOnce();
      expect(channels.recordChannel).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          channelId: 'new',
          initialAccess: 'readable',
          name: 'fresh',
          parentId: 'cat',
        }),
      );
    });

    it('does not record a channel the archive already holds', async () => {
      const { locator, state, channels } = buildLocator();
      await locator.registerChannel(state, 'known', undefined);
      expect(channels.recordChannel).not.toHaveBeenCalled();
    });

    it('records a channel without details', async () => {
      const { locator, state, channels } = buildLocator();
      await locator.registerChannel(state, 'bare', undefined);
      expect(channels.recordChannel).toHaveBeenCalledWith(
        expect.objectContaining({ channelId: 'bare', initialAccess: 'readable' }),
      );
    });
  });

  describe('locationOf and locationVisibility', () => {
    it('reports the guild and the parent of a channel', () => {
      const { locator, state } = buildLocator();
      expect(
        locator.locationOf(state, channelOf({ type: ChannelType.GuildText, parentId: 'cat' })),
      ).toEqual({ guildId: 'guild-1', parentId: 'cat' });
      expect(locator.locationOf(state, channelOf({ type: ChannelType.GuildText }))).toEqual({
        guildId: 'guild-1',
      });
    });

    it('reads a cached location, a private thread and a thread of a cached parent', () => {
      const { locator } = buildLocator();
      const cached = channelOf({ type: ChannelType.GuildText, canView: true });
      const parent = channelOf({ type: ChannelType.GuildText, canView: false });
      const guild: Guild = guildOf({ c1: cached, parent });
      expect(locator.locationVisibility(guild, location())).toBe(true);
      expect(
        locator.locationVisibility(guild, location({ id: 't1', type: ChannelType.PrivateThread })),
      ).toBe(false);
      expect(
        locator.locationVisibility(
          guild,
          location({ id: 't2', type: ChannelType.PublicThread, parentId: 'parent' }),
        ),
      ).toBe(false);
      expect(
        locator.locationVisibility(
          guild,
          location({ id: 't3', type: ChannelType.AnnouncementThread, parentId: 'parent' }),
        ),
      ).toBe(false);
    });

    it('cannot tell for an uncached channel or a thread without a parent', () => {
      const { locator } = buildLocator();
      const guild = guildOf();
      expect(locator.locationVisibility(guild, location({ id: 'x' }))).toBeUndefined();
      expect(
        locator.locationVisibility(guild, location({ id: 't', type: ChannelType.PublicThread })),
      ).toBeUndefined();
    });
  });
});
