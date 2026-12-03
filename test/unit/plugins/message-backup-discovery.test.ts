import { ChannelType, PermissionFlagsBits, type GuildBasedChannel } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import {
  discoverGuild,
  historyPermissionGap,
  isForbiddenDiscordError,
  isKnownDiscoveryGap,
  isMessageLocation,
  isPermissionGap,
  isThreadParent,
  type DiscoveryAdapter,
  type DiscoveryGap,
  type DiscoveryLocation,
} from '../../../src/plugins/message-backup/flow/discovery';

const text = (id: string): DiscoveryLocation => ({ id, type: ChannelType.GuildText });
const thread = (id: string, archivedAt?: string): DiscoveryLocation => ({
  id,
  type: ChannelType.PublicThread,
  parentId: '10',
  ...(archivedAt === undefined ? {} : { archivedAt }),
});

const adapterOf = (overrides: Partial<DiscoveryAdapter> = {}): DiscoveryAdapter => ({
  channels: async () => [text('10')],
  active: async () => [],
  archived: async () => ({ locations: [], hasMore: false }),
  ...overrides,
});

describe('discoverGuild inventory passes', () => {
  it('lists channels and active threads and marks where each was seen', async () => {
    const result = await discoverGuild(
      adapterOf({
        channels: async () => [text('10'), { id: '5', type: ChannelType.GuildCategory }],
        active: async () => [thread('t1'), text('10')],
      }),
    );
    expect(result.complete).toBe(true);
    expect(result.locations.find((location) => location.id === '10')?.passes).toEqual([
      'channels',
      'active',
    ]);
    expect(result.locations.find((location) => location.id === 't1')?.passes).toEqual(['active']);
    expect(result.messageLocations.map((location) => location.id)).toEqual(['10', 't1']);
  });

  it('reports a channel of a type it cannot archive as a gap but keeps it listed', async () => {
    const result = await discoverGuild(
      adapterOf({ channels: async () => [{ id: '7', type: ChannelType.GuildDirectory + 100 }] }),
    );
    expect(result.gaps).toEqual([
      {
        pass: 'channels',
        channelId: '7',
        reason: `unsupported-channel-type:${ChannelType.GuildDirectory + 100}`,
      },
    ]);
    expect(result.locations.map((location) => location.id)).toEqual(['7']);
    expect(result.messageLocations).toEqual([]);
  });

  it('reports a failed channel list or active thread list without hiding the other', async () => {
    const result = await discoverGuild(
      adapterOf({
        channels: async () => Promise.reject(new Error('channels down')),
        active: async () => Promise.reject(new Error('active down')),
      }),
    );
    expect(result.complete).toBe(false);
    expect(result.gaps).toEqual([
      { pass: 'channels', reason: 'Error: channels down' },
      { pass: 'active', reason: 'Error: active down' },
    ]);
    const onlyActive = await discoverGuild(
      adapterOf({ active: async () => Promise.reject(new Error('active down')) }),
    );
    expect(onlyActive.locations.map((location) => location.id)).toEqual(['10']);
    expect(onlyActive.gaps).toEqual([{ pass: 'active', reason: 'Error: active down' }]);
  });

  it('returns a cancelled gap at once for an aborted signal and before each initial call', async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = adapterOf({ channels: vi.fn(async () => [text('10')]) });
    const before = await discoverGuild(adapter, { signal: controller.signal });
    expect(before).toEqual({
      locations: [],
      messageLocations: [],
      gaps: [{ pass: 'channels', reason: 'archive-discovery-cancelled' }],
      complete: false,
    });
    expect(adapter.channels).not.toHaveBeenCalled();
  });

  it('records cancellation that arrives while the inventory is being read', async () => {
    const controller = new AbortController();
    const result = await discoverGuild(
      adapterOf({
        channels: async () => {
          controller.abort();
          return [text('10')];
        },
      }),
      { signal: controller.signal },
    );
    expect(result.gaps.map((gap) => gap.reason)).toContain('Error: archive-discovery-cancelled');
    expect(result.complete).toBe(false);
  });
});

describe('discoverGuild archived thread paging', () => {
  it('pages public archives back in time by their oldest archive time', async () => {
    const archived = vi.fn(async (_parent: string, pass: string, before?: string) => {
      if (pass !== 'public') return { locations: [], hasMore: false };
      if (before === undefined)
        return {
          locations: [thread('a', '2026-03-02T00:00:00Z'), thread('b', '2026-03-01T00:00:00Z')],
          hasMore: true,
        };
      return { locations: [thread('c', '2026-02-01T00:00:00Z')], hasMore: false };
    });
    const result = await discoverGuild(adapterOf({ archived }));
    expect(result.complete).toBe(true);
    expect(
      archived.mock.calls.filter((call) => call[1] === 'public').map((call) => call[2]),
    ).toEqual([undefined, '2026-03-01T00:00:00Z']);
    expect(result.locations.map((location) => location.id).sort()).toEqual(['10', 'a', 'b', 'c']);
  });

  it('pages joined private archives by thread id, comparing ids as big numbers', async () => {
    const archived = vi.fn(async (_parent: string, pass: string, before?: string) => {
      if (pass === 'private') throw new Error('403 private listing');
      if (pass !== 'joined-private') return { locations: [], hasMore: false };
      if (before === undefined)
        return {
          locations: [thread('9007199254740993'), thread('9007199254740992')],
          hasMore: true,
        };
      return { locations: [thread('9007199254740990')], hasMore: false };
    });
    const result = await discoverGuild(adapterOf({ archived }));
    expect(
      archived.mock.calls.filter((call) => call[1] === 'joined-private').map((call) => call[2]),
    ).toEqual([undefined, '9007199254740992']);
    expect(result.gaps).toEqual([
      { pass: 'private', channelId: '10', reason: 'Error: 403 private listing' },
    ]);
  });

  it.each([
    [
      'a page that does not move the cursor back',
      ['2026-03-01T00:00:00Z'],
      'archive-cursor-stalled',
    ],
    ['a page without any cursor', [], 'archive-cursor-stalled'],
  ])('stops at %s instead of looping', async (_name, archivedAts, reason) => {
    const archived = async (_parent: string, pass: string) =>
      pass === 'public'
        ? {
            locations: archivedAts.map((at, index) => thread(`t${index}`, at)),
            hasMore: true,
          }
        : { locations: [], hasMore: false };
    const stalledTwice = vi.fn(archived);
    const result = await discoverGuild(adapterOf({ archived: stalledTwice }));
    // The first page may name a cursor; the second page repeats it, which must stop the walk.
    expect(result.gaps.some((gap) => gap.reason === `Error: ${reason}`)).toBe(true);
    expect(result.complete).toBe(false);
  });

  it('refuses an archive time that is not a date', async () => {
    const archived = async (_parent: string, pass: string) =>
      pass === 'public'
        ? { locations: [thread('a', 'not-a-date')], hasMore: true }
        : { locations: [], hasMore: false };
    const result = await discoverGuild(adapterOf({ archived }));
    expect(result.gaps).toContainEqual({
      pass: 'public',
      channelId: '10',
      reason: 'Error: archive-cursor-stalled',
    });
  });

  it('marks a refused listing as forbidden so it counts as a permission limit', async () => {
    const archived = async (_parent: string, pass: string) => {
      if (pass === 'public') throw Object.assign(new Error('Missing Access'), { code: 50001 });
      return { locations: [], hasMore: false };
    };
    const result = await discoverGuild(adapterOf({ archived }));
    const gap = result.gaps.find((entry) => entry.pass === 'public')!;
    expect(gap).toMatchObject({ channelId: '10', forbidden: true });
    expect(isKnownDiscoveryGap(gap)).toBe(true);
  });

  it('asks only a text channel for private archives and every thread parent for public ones', async () => {
    const archived = vi.fn(async (_parent: string, _pass: string) => ({
      locations: [],
      hasMore: false,
    }));
    await discoverGuild(
      adapterOf({
        channels: async () => [
          { id: 'forum', type: ChannelType.GuildForum },
          { id: 'news', type: ChannelType.GuildAnnouncement },
          { id: 'voice', type: ChannelType.GuildVoice },
          text('room'),
        ],
        archived,
      }),
    );
    const asked = archived.mock.calls.map((call) => `${call[0]}:${call[1]}`).sort();
    expect(asked).toEqual(['forum:public', 'news:public', 'room:private', 'room:public']);
  });

  it('skips thread listings for parents once cancelled mid-discovery', async () => {
    const controller = new AbortController();
    const archived = vi.fn(async () => ({ locations: [], hasMore: false }));
    const result = await discoverGuild(
      adapterOf({
        channels: async () => {
          controller.abort();
          return [text('10')];
        },
        archived,
      }),
      { signal: controller.signal },
    );
    expect(archived).not.toHaveBeenCalled();
    expect(result.complete).toBe(false);
  });

  it('stops paging when cancelled between pages', async () => {
    const controller = new AbortController();
    const archived = vi.fn(async (_parent: string, pass: string) => {
      if (pass !== 'public') return { locations: [], hasMore: false };
      controller.abort();
      return { locations: [thread('a', '2026-03-01T00:00:00Z')], hasMore: true };
    });
    const result = await discoverGuild(adapterOf({ archived }), { signal: controller.signal });
    expect(archived.mock.calls.filter((call) => call[1] === 'public')).toHaveLength(1);
    expect(result.gaps).toContainEqual({
      pass: 'public',
      channelId: '10',
      reason: 'Error: archive-discovery-cancelled',
    });
  });
});

describe('discovery gap classification', () => {
  const gap = (overrides: Partial<DiscoveryGap>): DiscoveryGap => ({
    pass: 'channels',
    reason: 'x',
    ...overrides,
  });

  it.each([
    [gap({ pass: 'history', reason: 'missing-view-channel' }), true],
    [gap({ pass: 'history', reason: 'bot-member-unavailable' }), false],
    [gap({ pass: 'channels', reason: 'unsupported-channel-type:99' }), true],
    [gap({ pass: 'channels', reason: 'Error: 500' }), false],
    [gap({ pass: 'active', reason: 'Error: 403', forbidden: true }), false],
    [gap({ pass: 'public', forbidden: true }), true],
    [gap({ pass: 'private' }), false],
    [gap({ pass: 'joined-private', forbidden: true }), true],
  ])('classifies %j as known=%s', (entry, known) => {
    expect(isKnownDiscoveryGap(entry)).toBe(known);
  });

  it('refuses an unknown pass instead of guessing', () => {
    expect(() => isKnownDiscoveryGap({ pass: 'sideways', reason: 'x' } as never)).toThrow(
      'Unknown discovery pass: sideways',
    );
  });

  it('knows permission gaps, thread parents and message locations', () => {
    expect(isPermissionGap('missing-connect')).toBe(true);
    expect(isPermissionGap('bot-member-unavailable')).toBe(false);
    expect(isThreadParent({ type: ChannelType.GuildForum })).toBe(true);
    expect(isThreadParent({ type: ChannelType.GuildVoice })).toBe(false);
    expect(isMessageLocation({ type: ChannelType.GuildVoice })).toBe(true);
    expect(isMessageLocation({ type: ChannelType.GuildCategory })).toBe(false);
  });

  it.each([
    [{ code: 50001 }, true],
    [{ code: 50013 }, true],
    [{ code: 10003, status: 403 }, true],
    [{ code: 10003, status: 404 }, false],
    [{ status: 403 }, false],
    [{ code: '50001' }, false],
    ['plain', false],
    [null, false],
  ])('answers %j as forbidden=%s', (error, forbidden) => {
    expect(isForbiddenDiscordError(error)).toBe(forbidden);
  });
});

describe('historyPermissionGap', () => {
  const channelWith = (
    type: ChannelType,
    options: { member?: object | null; flags?: bigint[] | null },
  ): GuildBasedChannel =>
    ({
      type,
      guild: { members: { me: options.member === undefined ? {} : options.member } },
      permissionsFor: () =>
        options.flags === null ? null : { has: (flag: bigint) => options.flags!.includes(flag) },
    }) as never;

  it('waits for the bot member before judging permissions', () => {
    expect(
      historyPermissionGap(channelWith(ChannelType.GuildText, { member: null, flags: [] })),
    ).toBe('bot-member-unavailable');
  });

  it('names the first missing permission', () => {
    const view = PermissionFlagsBits.ViewChannel;
    const history = PermissionFlagsBits.ReadMessageHistory;
    expect(historyPermissionGap(channelWith(ChannelType.GuildText, { flags: null }))).toBe(
      'missing-view-channel',
    );
    expect(historyPermissionGap(channelWith(ChannelType.GuildText, { flags: [history] }))).toBe(
      'missing-view-channel',
    );
    expect(historyPermissionGap(channelWith(ChannelType.GuildText, { flags: [view] }))).toBe(
      'missing-read-message-history',
    );
    expect(
      historyPermissionGap(channelWith(ChannelType.GuildVoice, { flags: [view, history] })),
    ).toBe('missing-connect');
    expect(
      historyPermissionGap(channelWith(ChannelType.GuildStageVoice, { flags: [view, history] })),
    ).toBe('missing-connect');
  });

  it('accepts a channel the bot can read', () => {
    const flags = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.Connect,
    ];
    expect(historyPermissionGap(channelWith(ChannelType.GuildText, { flags }))).toBeUndefined();
    expect(historyPermissionGap(channelWith(ChannelType.GuildVoice, { flags }))).toBeUndefined();
  });
});
