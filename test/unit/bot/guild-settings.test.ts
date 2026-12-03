/* eslint-disable import-x/first */
import { describe, expect, it, vi } from 'vitest';
import { Collection, ChannelType } from 'discord.js';
import type { GuildSettingsServiceOptions } from '../../../src/application/guild-settings/service';
const hooks = vi.hoisted(() => ({ options: vi.fn() }));
vi.mock('../../../src/application/guild-settings/service', () => ({
  GuildSettingsService: vi.fn(function (options: GuildSettingsServiceOptions) {
    hooks.options(options);
  }),
}));
import { createGuildSettings } from '../../../src/bot/guild-settings';
import {
  defaultGuildSettings,
  cloneSettings,
  type GuildSettingsActor,
} from '../../../src/core/guild-settings';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';

const identity = {
  botId: '100000000000000001',
  guildId: '200000000000000001',
  userId: '300000000000000001',
};
const actor: GuildSettingsActor = { ...identity, manager: true, roleIds: [] };
const build = (
  config: Parameters<typeof createGuildSettings>[1] = {},
  capabilities: Parameters<typeof createGuildSettings>[2] = {},
) => {
  const permissions = { has: vi.fn(() => true) };
  const member = { roles: { cache: new Collection() }, permissions };
  const fetch = vi.fn(async () => member);
  const fetchChannel = vi.fn();
  const guild = {
    id: identity.guildId,
    ownerId: '400000000000000001',
    members: { fetch, me: {} },
    channels: { cache: new Collection(), fetch: fetchChannel },
    roles: { fetch: vi.fn() },
  };
  const { bot } = buildFakeBot({
    clientId: identity.botId,
    client: { guilds: { cache: new Map([[guild.id, guild]]) } },
  });
  createGuildSettings(
    bot,
    {
      commands: ['giveaway', 'talk'],
      guild_settings: { maxRandomProbability: 0.05, minCooldownSeconds: 2 },
      ...config,
    },
    capabilities,
  );
  const options = hooks.options.mock.lastCall?.[0] as GuildSettingsServiceOptions;
  return { options, permissions, fetch, fetchChannel, guild };
};

describe('Shared guild settings composition', () => {
  it.each([
    { config: {}, available: false },
    { config: { providers: ['pixiv'] }, available: false },
    { config: { pixivProxyHosts: ['phixiv.net'] }, available: true },
    { config: { pixivProxyHosts: ['phixiv.net'], providers: ['twitter'] }, available: false },
  ])(
    'advertises Pixiv only when configured and allowed: $config',
    async ({ config, available }) => {
      const { options } = build({ social_link_preview: config });
      expect(options.capabilities.socialProviders.includes('pixiv')).toBe(available);
      expect(
        defaultGuildSettings(options.capabilities).socialPreview.providers.includes('pixiv'),
      ).toBe(available);
    },
  );
  it('starts Tomori earthquake delivery off even when both sources are available', () => {
    const { options } = build({}, { earthquake: { alerts: true, reports: true } });
    expect(options.capabilities.earthquake).toEqual({ alerts: true, reports: true });
    expect(defaultGuildSettings(options.capabilities).earthquake).toEqual({
      alertsEnabled: false,
      reportsEnabled: false,
      channelId: null,
      roleId: null,
    });
  });
  it('accepts enabled earthquake notifications without a role and rechecks destination permissions', async () => {
    const { options, fetchChannel } = build({}, { earthquake: { alerts: true, reports: true } });
    const committed = defaultGuildSettings(options.capabilities);
    committed.earthquake.channelId = '500000000000000001';
    const draft = cloneSettings(committed);
    draft.earthquake.alertsEnabled = true;
    const has = vi.fn(() => true);
    fetchChannel.mockResolvedValue({
      guildId: identity.guildId,
      type: ChannelType.GuildText,
      permissionsFor: () => ({ has }),
    });
    await expect(options.validateResources?.(draft, actor, committed)).resolves.toBeUndefined();
    expect(fetchChannel).toHaveBeenCalled();
    has.mockReturnValue(false);
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
    });
  });
  it.each(['missing', 'foreign', 'everyone'])(
    'rejects an %s earthquake notification role',
    async (kind) => {
      const { options, guild } = build();
      const committed = defaultGuildSettings(options.capabilities);
      const draft = cloneSettings(committed);
      draft.earthquake.roleId = kind === 'everyone' ? identity.guildId : '600000000000000001';
      guild.roles.fetch.mockResolvedValue(
        kind === 'missing'
          ? null
          : { guild: { id: kind === 'foreign' ? '200000000000000002' : identity.guildId } },
      );
      await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
        code: 'invalid',
      });
    },
  );
  it.each([
    ['a human member', 'member', undefined],
    ['a bot', 'bot', 'invalid'],
    ['someone outside the server', 'unknown', 'invalid'],
  ] as const)('rechecks a claim reviewer who is %s', async (_name, kind, code) => {
    const { options, fetch, guild } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    const reviewer = '700000000000000001';
    draft.threadManagement.claimReviewerUserIds = [reviewer];
    draft.threadManagement.claimReviewerRoleIds = ['600000000000000001'];
    guild.roles.fetch.mockResolvedValue({ guild: { id: identity.guildId } });
    const actorMember = await fetch();
    fetch.mockImplementation(async (query?: { user: string }) => {
      if (query?.user !== reviewer) return actorMember;
      if (kind === 'unknown') throw Object.assign(new Error('Unknown Member'), { code: 10007 });
      return { ...actorMember, user: { bot: kind === 'bot' } } as never;
    });
    const result = options.validateResources?.(draft, actor, committed);
    if (code) await expect(result).rejects.toMatchObject({ code });
    else await expect(result).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith({ user: reviewer, force: true });
    expect(guild.roles.fetch).toHaveBeenCalledWith('600000000000000001', { force: true });
  });
  it('does not turn a failed claim reviewer lookup into a rejected selection', async () => {
    const { options, fetch } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    draft.threadManagement.claimReviewerUserIds = ['700000000000000001'];
    const actorMember = await fetch();
    fetch.mockImplementation(async (query?: { user: string }) => {
      if (query?.user === '700000000000000001') throw new Error('Gateway timeout');
      return actorMember;
    });
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toThrow(
      'Gateway timeout',
    );
  });
  it('forces a current member read rather than authorizing a cached role', async () => {
    const { options, fetch, permissions } = build();
    permissions.has.mockReturnValue(false);
    const current = await options.resolveActor?.(identity);
    expect(fetch).toHaveBeenCalledWith({ user: identity.userId, force: true });
    expect(current?.manager).toBe(false);
    expect(current?.roleIds).toEqual([]);
  });
  it('rejects a destination belonging to another server', async () => {
    const { options, fetchChannel } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    draft.channels.debug = '500000000000000001';
    fetchChannel.mockResolvedValue({ guildId: '200000000000000002', type: ChannelType.GuildText });
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
    });
  });
  it('rechecks management authority before committing protected settings', async () => {
    const { options, permissions } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    draft.access.mode = 'everyone';
    permissions.has.mockReturnValue(false);
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
  it('does not require access to an unchanged private destination for a delegated edit', async () => {
    const { options, fetchChannel, permissions } = build();
    const committed = defaultGuildSettings(options.capabilities);
    committed.channels.debug = '500000000000000001';
    committed.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    const draft = cloneSettings(committed);
    draft.autoReply.probability = 0.01;
    permissions.has.mockReturnValue(false);
    await expect(
      options.validateResources?.(draft, { ...actor, manager: false }, committed),
    ).resolves.toBeUndefined();
    expect(fetchChannel).not.toHaveBeenCalled();
  });
  it('constrains guild preferences to the configured deployment capabilities', () => {
    const { options } = build();
    expect(options.capabilities.maxRandomProbability).toBe(0.05);
    expect(options.capabilities.minCooldownSeconds).toBe(2);
    expect(options.capabilities.features.giveaways).toBe(true);
    expect(options.capabilities.features.social_preview).toBe(false);
  });
  it.each([
    [['fun'], ['entertainment']],
    [['menu_get_avatar'], ['entertainment']],
    [['level'], ['reports']],
    [['vote'], ['moderation_vote']],
    [['activity'], ['activities', 'roll_call']],
  ] as const)('offers the features behind commands %j', (commands, expected) => {
    const { options } = build({ commands: [...commands] });
    const { features } = options.capabilities;
    for (const feature of ['entertainment', 'reports', 'moderation_vote', 'roll_call'] as const)
      expect(features[feature], feature).toBe(expected.some((name) => name === feature));
  });

  it('treats a member who left the server as unauthorized', async () => {
    const { options, fetch } = build();
    fetch.mockRejectedValue(Object.assign(new Error('Unknown Member'), { code: 10007 }));
    await expect(options.resolveActor?.(identity)).rejects.toMatchObject({ code: 'forbidden' });
    const committed = defaultGuildSettings(options.capabilities);
    await expect(
      options.validateResources?.(cloneSettings(committed), actor, committed),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('does not hide other member lookup failures behind a refusal', async () => {
    const { options, fetch } = build();
    fetch.mockRejectedValue(new Error('Gateway timeout'));
    await expect(options.resolveActor?.(identity)).rejects.toThrow('Gateway timeout');
  });

  it('refuses a server the bot is no longer in', async () => {
    const { options } = build();
    const lost = { ...identity, guildId: '200000000000000099' };
    await expect(options.resolveActor?.(lost)).rejects.toMatchObject({ code: 'forbidden' });
    const committed = defaultGuildSettings(options.capabilities);
    await expect(
      options.validateResources?.(cloneSettings(committed), { ...actor, ...lost }, committed),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('hands out the repository of a connected server and refuses one without a database', () => {
    const guildSettings = { find: vi.fn() };
    const { bot } = buildFakeBot({
      clientId: identity.botId,
      client: { guilds: { cache: new Map() } },
      getRepos: (guildId: string) => (guildId === identity.guildId ? { guildSettings } : undefined),
    });
    createGuildSettings(bot, {});
    const options = hooks.options.mock.lastCall?.[0] as GuildSettingsServiceOptions;
    expect(options.repo(identity.guildId)).toBe(guildSettings);
    expect(() => options.repo('200000000000000002')).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  });

  it('requires a destination before earthquake notifications can be switched on', async () => {
    const { options } = build({}, { earthquake: { alerts: true, reports: true } });
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    draft.earthquake.reportsEnabled = true;
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
      message: 'Earthquake notifications require a destination',
    });
  });

  it('fetches the bot member when the cache has not seen it', async () => {
    const { options, guild } = build();
    const fetchMe = vi.fn(async () => ({ id: 'bot-member' }));
    Object.assign(guild.members, { me: null, fetchMe });
    const committed = defaultGuildSettings(options.capabilities);
    await expect(
      options.validateResources?.(cloneSettings(committed), actor, committed),
    ).resolves.toBeUndefined();
    expect(fetchMe).toHaveBeenCalledOnce();
  });

  it.each([
    ['includes', 'channelIds'],
    ['excludes', 'excludedChannelIds'],
  ] as const)('rechecks that the editor can see a channel a feature %s', async (_name, key) => {
    const { options, fetchChannel } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    draft.features.giveaways[key] = ['500000000000000001'];
    const has = vi.fn(() => true);
    fetchChannel.mockResolvedValue({
      guildId: identity.guildId,
      permissionsFor: () => ({ has }),
    });
    await expect(options.validateResources?.(draft, actor, committed)).resolves.toBeUndefined();
    expect(fetchChannel).toHaveBeenCalledWith('500000000000000001', { force: true });
    has.mockReturnValue(false);
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
      message: 'Channel is unavailable',
    });
    fetchChannel.mockResolvedValue(null);
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it.each([
    [
      'access.roleIds',
      (draft: ReturnType<typeof cloneSettings>, id: string) => draft.access.roleIds.push(id),
    ],
    [
      'moderationVote.voterRoleIds',
      (draft: ReturnType<typeof cloneSettings>, id: string) =>
        draft.moderationVote.voterRoleIds.push(id),
    ],
    [
      'threadVote.voterRoleIds',
      (draft: ReturnType<typeof cloneSettings>, id: string) =>
        draft.threadVote.voterRoleIds.push(id),
    ],
    [
      'announcements.publisherRoleIds',
      (draft: ReturnType<typeof cloneSettings>, id: string) =>
        draft.announcements.publisherRoleIds.push(id),
    ],
  ] as const)('only accepts roles of this server in %s', async (_path, add) => {
    const { options, guild } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    add(draft, '600000000000000001');
    guild.roles.fetch.mockResolvedValue({ guild: { id: identity.guildId } });
    await expect(options.validateResources?.(draft, actor, committed)).resolves.toBeUndefined();
    guild.roles.fetch.mockResolvedValue({ guild: { id: '200000000000000002' } });
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
      message: 'Editor role is unavailable',
    });
  });

  it('rechecks the earthquake role whenever notifications stay active after a related change', async () => {
    const { options, guild, fetchChannel } = build(
      {},
      { earthquake: { alerts: true, reports: true } },
    );
    const committed = defaultGuildSettings(options.capabilities);
    committed.earthquake = {
      alertsEnabled: true,
      reportsEnabled: false,
      channelId: '500000000000000001',
      roleId: '600000000000000001',
    };
    const draft = cloneSettings(committed);
    draft.earthquake.reportsEnabled = true;
    fetchChannel.mockResolvedValue({
      guildId: identity.guildId,
      type: ChannelType.GuildAnnouncement,
      permissionsFor: () => ({ has: () => true }),
    });
    guild.roles.fetch.mockResolvedValue(null);
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      message: 'Editor role is unavailable',
    });
    expect(guild.roles.fetch).toHaveBeenCalledWith('600000000000000001', { force: true });
  });

  it.each([
    ['a missing channel', null],
    ['a voice channel', { guildId: identity.guildId, type: ChannelType.GuildVoice }],
  ])('rejects %s as a destination', async (_name, channel) => {
    const { options, fetchChannel } = build();
    const committed = defaultGuildSettings(options.capabilities);
    const draft = cloneSettings(committed);
    draft.channels.event = '500000000000000001';
    fetchChannel.mockResolvedValue(channel);
    await expect(options.validateResources?.(draft, actor, committed)).rejects.toMatchObject({
      code: 'invalid',
      message: 'Destination is unavailable',
    });
  });
});
