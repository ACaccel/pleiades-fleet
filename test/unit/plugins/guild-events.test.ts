/* eslint-disable import-x/first */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock logGuildEvent so tests can assert the local audit line independently of
// the embed — it now fires unconditionally, even when rank suppresses the
// mirror. importOriginal keeps logError / logSystem real.
vi.mock('@core/logger', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  logGuildEvent: vi.fn(),
}));

// Mock archiveDeletedAttachments so the unconditional-archival test can assert
// it fires even when the embed is rank-suppressed; importOriginal keeps
// ancestorChannelIdsOf (the real ancestry walk) intact for the suppression tests.
vi.mock('../../../src/infra/discord', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  archiveDeletedAttachments: vi.fn(async () => undefined),
}));

import {
  Collection,
  ComponentType,
  MessageFlags,
  type Channel,
  type Message,
  type TextChannel,
} from 'discord.js';
import { logGuildEvent } from '@core/logger';
import { archiveDeletedAttachments } from '../../../src/infra/discord';
import { createGuildEventsPlugin } from '../../../src/plugins/guild-events';
import { handleGuildCreate } from '../../../src/plugins/guild-events/handlers/guild-create';
import { safeSend } from '../../../src/plugins/guild-events/handlers/shared';
import {
  createPermissionRankPolicy,
  type GuildOnboardingPort,
  type PermissionRankPolicy,
} from '../../../src/core/plugin';
import type { GuildRegistry } from '../../../src/bot/guild-registry';
import { buildSendableChannel } from '../../fixtures/discord/channel-builder';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { buildGuildEventsContext, GUILD_EVENTS_BOT_ID } from '../../fixtures/guild-events-context';
import { buildGuildRegistry } from '../../fixtures/guild-registry';
import { buildPluginContext } from '../../fixtures/runtime';
import { messageUpdateView, type EventPayload } from '../../../src/plugins/guild-events/views';
import { ofType, texts, topLevel } from '../../helpers/v2-message';

describe('createGuildEventsPlugin', () => {
  it('declares its event subscriptions (config block optional)', () => {
    const plugin = createGuildEventsPlugin(undefined, { botId: GUILD_EVENTS_BOT_ID });
    expect(plugin.id).toBe('guild-events');
    expect(plugin.init).toBeTypeOf('function');
    expect(plugin.events?.messageCreate).toBeTypeOf('function');
    expect(plugin.events?.messageUpdate).toBeTypeOf('function');
    expect(plugin.events?.messageDelete).toBeTypeOf('function');
    expect(plugin.events?.messageDeleteBulk).toBeTypeOf('function');
    expect(plugin.events?.guildMemberUpdate).toBeTypeOf('function');
    expect(plugin.events?.guildCreate).toBeTypeOf('function');
  });

  it('refuses to run an event that somehow precedes init', async () => {
    // The host never dispatches to a plugin whose init did not run, so
    // this pins the invariant rather than a reachable code path.
    const handler = createGuildEventsPlugin(undefined, { botId: GUILD_EVENTS_BOT_ID }).events
      ?.messageDelete;
    if (handler === undefined) throw new Error('no messageDelete handler');
    await expect(handler(buildPluginContext(), buildMessage() as never)).rejects.toThrow(
      /dispatched before init/,
    );
  });
});

const card = (): EventPayload =>
  messageUpdateView(
    {
      author: { id: 'u1', name: 'User', avatarUrl: 'https://example.test/a.png' },
      channelId: 'c1',
      before: 'a',
      after: 'b',
      url: 'https://discord.com/channels/g1/c1/m1',
      at: 0,
    },
    (key) => key,
  );

describe('safeSend', () => {
  it('swallows channel.send rejections so the caller can keep running its audit-log side effects', async () => {
    const fakeChannel = {
      send: vi.fn(async () => {
        throw new Error('Missing Permissions');
      }),
    } as unknown as TextChannel;
    // Should NOT throw — that is the contract this regression test
    // protects: a Discord-side rejection here must not abort the
    // surrounding handler before its guildLogger / attachmentLogger
    // call sites run.
    await expect(
      safeSend(fakeChannel, card(), undefined, 'guild-1', 'message_update'),
    ).resolves.toBeUndefined();
    expect(fakeChannel.send).toHaveBeenCalledTimes(1);
  });

  it('forwards successful sends without error', async () => {
    const fakeChannel = {
      send: vi.fn(async () => undefined),
    } as unknown as TextChannel;
    await safeSend(fakeChannel, card(), undefined, 'guild-1', 'message_delete');
    expect(fakeChannel.send).toHaveBeenCalledTimes(1);
  });
});

describe('handleGuildCreate', () => {
  const fakeGuild = (id: string) => buildGuild({ id, name: `guild-${id}` });

  it('delegates onboarding of a new guild to the GuildOnboardingPort', async () => {
    const onboardGuild = vi.fn(async () => ({
      guildId: 'g-1',
      databaseConnected: true,
      commandsRegistered: true,
    }));
    const port: GuildOnboardingPort = { onboardGuild };

    await handleGuildCreate(port, undefined, fakeGuild('g-1'));

    expect(onboardGuild).toHaveBeenCalledTimes(1);
    expect(onboardGuild).toHaveBeenCalledWith('g-1');
  });

  it('swallows a port failure so a dispatcher subscription never rejects', async () => {
    const port: GuildOnboardingPort = {
      onboardGuild: vi.fn(async () => {
        throw new Error('connect failed');
      }),
    };

    // Regression contract: onboarding is a structural side effect; a
    // failure is logged, not rethrown.
    await expect(handleGuildCreate(port, undefined, fakeGuild('g-2'))).resolves.toBeUndefined();
  });
});

/**
 * Behaviour: rank gates DISCLOSURE only. For a channel above the `guild_events`
 * ceiling the Discord embed is withheld, but the local audit line and the
 * attachment archival still run. Drives the real `messageUpdate` /
 * `messageDelete` handlers with a live IoC container holding a real
 * (static-config) policy and a fake event channel; the channel's `send` spy is
 * the disclosure probe (fires only when NOT suppressed) while the mocked
 * `logGuildEvent` / `archiveDeletedAttachments` are the local-record probes
 * (fire regardless of rank).
 */
describe('guild-events disclosure gating by permission_rank', () => {
  const registryWith = (eventChannel: Channel): GuildRegistry =>
    buildGuildRegistry({
      channels: (_guildId, name) => (name === 'event' ? eventChannel : undefined),
    });

  /**
   * The host resolves a plugin's dependencies in `init` and only then
   * attaches its event subscriptions, so a hand-driven dispatch has to
   * run the same two steps in the same order.
   */
  const initedPlugin = async (
    registry: GuildRegistry,
    policy: PermissionRankPolicy,
  ): Promise<{
    plugin: ReturnType<typeof createGuildEventsPlugin>;
    ctx: ReturnType<typeof buildGuildEventsContext>;
  }> => {
    // These cases are about rank gating, not caching. Disabling the
    // cache keeps them on the download path they were written for and
    // stops them reading the developer's real `data/` tree.
    const plugin = createGuildEventsPlugin(
      { attachment_cache: { enabled: false } },
      { botId: GUILD_EVENTS_BOT_ID },
    );
    const ctx = buildGuildEventsContext({ registry, policy });
    await plugin.init?.(ctx);
    return { plugin, ctx };
  };

  type ChannelStub = { parentId: string | null };
  const NO_LOOKUP = { get: (): ChannelStub | undefined => undefined };

  // `lookup` resolves intermediate ancestors so the effective-rank walk can
  // climb past the immediate parent (thread → channel → category).
  const message = (
    channelId: string,
    content: string,
    parentId: string | null = null,
    lookup: { get: (id: string) => ChannelStub | undefined } = NO_LOOKUP,
  ): Message =>
    buildMessage({
      content,
      guild: { id: 'g1', name: 'Guild', channels: { cache: lookup } },
      channel: { id: channelId, parentId },
      url: `https://discord.com/channels/g1/${channelId}/m1`,
    });

  type AttachmentStub = { id: string; name: string; url: string; contentType: string | null };

  // A delete/edit message carrying attachments — drives the archival and the
  // attachment-metadata audit assertions.
  const messageWithAttachments = (
    channelId: string,
    content: string,
    attachments: readonly AttachmentStub[],
  ): Message =>
    buildMessage({
      content,
      guild: { id: 'g1', name: 'Guild', channels: { cache: NO_LOOKUP } },
      channel: { id: channelId, parentId: null },
      attachments: new Collection(attachments.map((a) => [a.id, a])),
    });

  // A partial delete whose fetch() rejects ("Unknown Message", the usual case
  // for an uncached deletion) — proves the local record still runs on failure.
  const partialDeleteThatRejectsFetch = (channelId: string): Message =>
    buildMessage({
      content: null,
      guild: { id: 'g1', name: 'Guild', channels: { cache: NO_LOOKUP } },
      channel: { id: channelId, parentId: null },
      partial: true,
      fetch: vi.fn(async () => {
        throw new Error('Unknown Message');
      }),
    });

  // `forum` is ranked so a thread under it (itself unlisted = rank 0) inherits
  // the parent's rank and is suppressed; `cat` proves the full-ancestry case.
  const policy = createPermissionRankPolicy({ g1: { channels: { private: 1, forum: 1, cat: 1 } } });

  const fireUpdate = async (
    channelId: string,
    channel: Channel,
    parentId: string | null = null,
    lookup?: { get: (id: string) => ChannelStub | undefined },
  ): Promise<void> => {
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.messageUpdate;
    if (handler === undefined) throw new Error('no messageUpdate handler');
    await handler(
      ctx,
      message(channelId, 'old', parentId, lookup) as Parameters<typeof handler>[1],
      message(channelId, 'new', parentId, lookup) as Parameters<typeof handler>[2],
    );
  };

  const fireDelete = async (channelId: string, channel: Channel): Promise<void> => {
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.messageDelete;
    if (handler === undefined) throw new Error('no messageDelete handler');
    await handler(ctx, message(channelId, 'gone') as Parameters<typeof handler>[1]);
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mirrors a message edit in a rank-0 (public) channel — card AND audit fire', async () => {
    const { channel, send } = buildSendableChannel();
    await fireUpdate('public', channel);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0] as EventPayload;
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.allowedMentions).toEqual({ parse: [] });
    const components = topLevel(payload);
    expect(components[0]?.accent_color).toBe(0x5865f2);
    expect(texts(components)).toContain('**replies:guild_events.message_update.before**\n> old');
    expect(ofType(components, ComponentType.Button)[0]?.url).toBe(
      'https://discord.com/channels/g1/public/m1',
    );
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('does not disclose an edit above the ceiling but still records it locally', async () => {
    const { channel, send } = buildSendableChannel();
    await fireUpdate('private', channel);
    expect(send).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('does not disclose an edit in a thread under a ranked parent forum but still records it', async () => {
    const { channel, send } = buildSendableChannel();
    await fireUpdate('thread', channel, 'forum'); // thread rank 0, parent forum rank 1
    expect(send).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('does not disclose an edit in a thread nested under a private category but still records it', async () => {
    const { channel, send } = buildSendableChannel();
    // thread 'th' → channel 'ch-cat' (unlisted) → category 'cat' (rank 1); the
    // lookup resolves the intermediate channel so the walk reaches the category.
    const lookup = { get: (id: string) => (id === 'ch-cat' ? { parentId: 'cat' } : undefined) };
    await fireUpdate('th', channel, 'ch-cat', lookup);
    expect(send).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('does not disclose a delete above the ceiling but still records it locally', async () => {
    const { channel, send } = buildSendableChannel();
    await fireDelete('private', channel);
    expect(send).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('mirrors a message delete in a rank-0 channel — card AND audit fire', async () => {
    const { channel, send } = buildSendableChannel();
    await fireDelete('public', channel);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0] as EventPayload;
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(topLevel(payload)[0]?.accent_color).toBe(0x99aab5);
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('shows every image of a mirrored delete in one gallery and archives them all', async () => {
    const { channel, send } = buildSendableChannel();
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.messageDelete;
    if (handler === undefined) throw new Error('no messageDelete handler');
    const attachments: AttachmentStub[] = [
      { id: 'a1', name: 'one.png', url: 'https://cdn.test/one.png', contentType: 'image/png' },
      { id: 'a2', name: 'two.jpg', url: 'https://cdn.test/two.jpg', contentType: 'image/jpeg' },
      {
        id: 'a3',
        name: 'doc.pdf',
        url: 'https://cdn.test/doc.pdf',
        contentType: 'application/pdf',
      },
    ];
    await handler(
      ctx,
      messageWithAttachments('public', 'gone', attachments) as Parameters<typeof handler>[1],
    );
    const components = topLevel(send.mock.calls[0]?.[0] as EventPayload);
    expect(
      ofType(components, ComponentType.MediaGallery)[0]?.items?.map((item) => item.media.url),
    ).toEqual(['https://cdn.test/one.png', 'https://cdn.test/two.jpg']);
    expect(texts(components).join('\n')).toContain('[doc.pdf](https://cdn.test/doc.pdf)');
    expect(archiveDeletedAttachments).toHaveBeenCalledTimes(1);
  });

  it('mirrors a role change as a card whose role mentions never ping', async () => {
    const { channel, send } = buildSendableChannel();
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.guildMemberUpdate;
    if (handler === undefined) throw new Error('no guildMemberUpdate handler');
    const roles = (ids: string[]) => new Collection(ids.map((id) => [id, { id }]));
    const user = {
      id: 'u1',
      username: 'user',
      displayAvatarURL: () => 'https://example.test/a.png',
    };
    const guild = { id: 'g1', name: 'Guild' };
    const member = (ids: string[]) => ({
      partial: false,
      user,
      guild,
      roles: { cache: roles(ids) },
    });
    await handler(
      ctx,
      member(['r1', 'r2']) as unknown as Parameters<typeof handler>[1],
      member(['r2', 'r3']) as unknown as Parameters<typeof handler>[2],
    );
    const payload = send.mock.calls[0]?.[0] as EventPayload;
    expect(payload.allowedMentions).toEqual({ parse: [] });
    const lines = texts(topLevel(payload));
    expect(lines).toContain('**replies:guild_events.role_update.added**\n<@&r3>');
    expect(lines).toContain('**replies:guild_events.role_update.removed**\n<@&r1>');
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  describe('role changes with guild settings and partial members', () => {
    const memberFor = (ids: string[], overrides: Record<string, unknown> = {}) => ({
      partial: false,
      user: {
        id: 'u1',
        username: 'user',
        displayAvatarURL: () => 'https://example.test/a.png',
      },
      guild: { id: 'g1', name: 'Guild' },
      roles: { cache: new Collection(ids.map((id) => [id, { id }])) },
      ...overrides,
    });

    const fireRoleChange = async (
      settings: { get: (guildId: string) => unknown } | undefined,
      before: ReturnType<typeof memberFor>,
      after: ReturnType<typeof memberFor>,
    ) => {
      const { channel, send } = buildSendableChannel();
      const plugin = createGuildEventsPlugin(
        { attachment_cache: { enabled: false } },
        { botId: GUILD_EVENTS_BOT_ID, settings: settings as never },
      );
      const ctx = buildGuildEventsContext({ registry: registryWith(channel), policy });
      await plugin.init?.(ctx);
      await plugin.events?.guildMemberUpdate?.(ctx, before as never, after as never);
      return send;
    };

    it('keeps the audit line but posts no card when the server switched guild events off', async () => {
      const settings = {
        get: () => ({ settings: { features: { guild_events: { enabled: false } } } }),
      };
      const send = await fireRoleChange(settings, memberFor(['r1']), memberFor(['r1', 'r2']));
      expect(send).not.toHaveBeenCalled();
      expect(logGuildEvent).toHaveBeenCalledTimes(1);
    });

    it('posts the card when the server keeps guild events on', async () => {
      const settings = {
        get: () => ({ settings: { features: { guild_events: { enabled: true } } } }),
      };
      const send = await fireRoleChange(settings, memberFor(['r1']), memberFor(['r1', 'r2']));
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('treats a server without loaded settings as having guild events off', async () => {
      const send = await fireRoleChange({ get: () => undefined }, memberFor([]), memberFor(['r1']));
      expect(send).not.toHaveBeenCalled();
      expect(logGuildEvent).toHaveBeenCalledTimes(1);
    });

    it('ignores an update that changed no roles, without fetching partial members', async () => {
      const fetch = vi.fn(async () => undefined);
      const send = await fireRoleChange(
        undefined,
        memberFor(['r1'], { partial: true, fetch }),
        memberFor(['r1'], { partial: true, fetch }),
      );
      expect(send).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(logGuildEvent).not.toHaveBeenCalled();
    });

    it('completes partial members before reading the change', async () => {
      const oldFetch = vi.fn(async () => undefined);
      const newFetch = vi.fn(async () => undefined);
      const send = await fireRoleChange(
        undefined,
        memberFor(['r1'], { partial: true, fetch: oldFetch }),
        memberFor(['r1', 'r2'], { partial: true, fetch: newFetch }),
      );
      expect(oldFetch).toHaveBeenCalledOnce();
      expect(newFetch).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it('archives a deleted attachment in a suppressed channel — disclosure withheld, file still saved', async () => {
    const { channel, send } = buildSendableChannel();
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.messageDelete;
    if (handler === undefined) throw new Error('no messageDelete handler');
    const att: AttachmentStub = {
      id: 'a1',
      name: 'secret.png',
      url: 'https://cdn.test/secret.png',
      contentType: 'image/png',
    };
    await handler(
      ctx,
      messageWithAttachments('private', 'gone', [att]) as Parameters<typeof handler>[1],
    );
    expect(send).not.toHaveBeenCalled(); // not disclosed to Discord
    expect(archiveDeletedAttachments).toHaveBeenCalledTimes(1); // binary archived
    expect(vi.mocked(archiveDeletedAttachments).mock.calls[0]?.slice(1, 3)).toEqual(['g1', 'm1']);
    expect(logGuildEvent).toHaveBeenCalledTimes(1); // audit recorded
  });

  it('records attachment metadata in the local audit for a suppressed edit', async () => {
    const { channel, send } = buildSendableChannel();
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.messageUpdate;
    if (handler === undefined) throw new Error('no messageUpdate handler');
    const att: AttachmentStub = {
      id: 'a1',
      name: 'f.bin',
      url: 'https://cdn.test/f.bin',
      contentType: 'application/octet-stream',
    };
    await handler(
      ctx,
      messageWithAttachments('private', 'old', [att]) as Parameters<typeof handler>[1],
      messageWithAttachments('private', 'new', [att]) as Parameters<typeof handler>[2],
    );
    expect(send).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
    const details = vi.mocked(logGuildEvent).mock.calls[0]?.[3] as Record<string, unknown>;
    expect(details['attachments']).toEqual(['https://cdn.test/f.bin']);
  });

  it('still records a partial delete whose fetch rejects (no throw escapes the handler)', async () => {
    const { channel } = buildSendableChannel();
    const { plugin, ctx } = await initedPlugin(registryWith(channel), policy);
    const handler = plugin.events?.messageDelete;
    if (handler === undefined) throw new Error('no messageDelete handler');
    await expect(
      handler(ctx, partialDeleteThatRejectsFetch('public') as Parameters<typeof handler>[1]),
    ).resolves.toBeUndefined();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('records stable correlation ids (userId / channelId / messageId) in the delete audit', async () => {
    const { channel } = buildSendableChannel();
    await fireDelete('public', channel);
    const details = vi.mocked(logGuildEvent).mock.calls[0]?.[3] as Record<string, unknown>;
    expect(details).toMatchObject({ userId: 'u1', channelId: 'public', messageId: 'm1' });
  });
});
