import { PermissionFlagsBits, ChannelType, type Guild, type GuildMember } from 'discord.js';
import { z } from 'zod';
import type { BaseBot, Config } from './index';
import {
  changedSettingsPaths,
  FEATURES,
  ENTERTAINMENT_COMMANDS,
  GuildSettingsError,
  type GuildSettings,
  type GuildSettingsActor,
  type OperatorCapabilities,
} from '../core/guild-settings';
import { GuildSettingsService } from '../application/guild-settings/service';
import { assertSettingsAuthority, isGuildManager } from '../application/guild-settings/authority';
import { entertainmentCommandName } from '../application/guild-settings/entertainment';
import { parseSocialLinkPreviewConfig } from '../plugins/social-link-preview/config';
import { LINK_PREVIEW_PROVIDER_NAMES } from '../infra/link-preview';
import { GuildImageStore } from '../infra/guild-images/store';
import { isUnknownMemberError } from '../infra/discord/unknown-member';

interface SettingsConfig extends Config {
  social_link_preview?: unknown;
  guild_settings?: unknown;
}

export const guildSettingsOperatorSchema = z
  .object({
    maxRandomProbability: z.number().min(0).max(1).default(1),
    minCooldownSeconds: z.number().int().min(0).max(86400).default(0),
  })
  .strict();

const currentMember = async (guild: Guild, userId: string): Promise<GuildMember> => {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (error: unknown) {
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 10007)
      throw new GuildSettingsError('forbidden');
    throw error;
  }
};

/** The guild panel can tighten availability, never load a missing plugin. */
const capabilitiesOf = (
  config: SettingsConfig,
  options: Pick<OperatorCapabilities, 'earthquake' | 'profileRotation'>,
): OperatorCapabilities => {
  const limits = guildSettingsOperatorSchema.parse(config.guild_settings ?? {});
  const social = parseSocialLinkPreviewConfig(config.social_link_preview);
  const commands = new Set(config.commands ?? []);
  const features = Object.fromEntries(FEATURES.map((feature) => [feature, false])) as Record<
    (typeof FEATURES)[number],
    boolean
  >;
  Object.assign(features, {
    auto_reply: true,
    social_preview: social.enabled,
    guild_events: true,
    channel_logging: true,
    activities: commands.has('activity'),
    giveaways: commands.has('giveaway'),
    temp_roles: commands.has('role'),
    role_panels: commands.has('role'),
    thread_management: commands.has('thread'),
    thread_vote: commands.has('thread'),
    reports: commands.has('traffic') || commands.has('level'),
    entertainment: ENTERTAINMENT_COMMANDS.some((name) =>
      commands.has(entertainmentCommandName(name)),
    ),
    moderation_vote: commands.has('vote'),
    talk: commands.has('talk'),
    roll_call: commands.has('activity'),
    announcements: commands.has('announce'),
  });
  return {
    features,
    socialProviders: (social.providers ?? LINK_PREVIEW_PROVIDER_NAMES).filter(
      (name) => name !== 'pixiv' || social.pixivProxyHosts !== undefined,
    ),
    maxPreviewUrls: social.maxUrlsPerMessage,
    personas: commands.has('change_avatar'),
    ...options,
    ...limits,
  };
};

const validateResources = async (
  bot: BaseBot,
  settings: GuildSettings,
  actor: GuildSettingsActor,
  committed: GuildSettings,
): Promise<void> => {
  const guild = bot.client.guilds.cache.get(actor.guildId);
  if (!guild) throw new GuildSettingsError('forbidden');
  const paths = new Set(changedSettingsPaths(committed, settings));
  const member = await currentMember(guild, actor.userId);
  assertSettingsAuthority(
    {
      ...actor,
      manager: isGuildManager(guild.ownerId, actor.userId, member.permissions),
      roleIds: [...member.roles.cache.keys()],
    },
    committed,
    [...paths],
    settings,
  );
  const botMember = guild.members.me ?? (await guild.members.fetchMe());
  const channels = new Set<string>();
  const earthquakeChanged = [...paths].some((path) => path.startsWith('earthquake.'));
  const earthquakeActive = settings.earthquake.alertsEnabled || settings.earthquake.reportsEnabled;
  if (earthquakeChanged && earthquakeActive && settings.earthquake.channelId === null)
    throw new GuildSettingsError('invalid', 'Earthquake notifications require a destination');
  for (const feature of FEATURES) {
    for (const key of ['channelIds', 'excludedChannelIds'] as const) {
      if (paths.has(`features.${feature}.${key}`))
        settings.features[feature][key].forEach((id) => channels.add(id));
    }
  }
  const destinations: [string, string | null, boolean][] = [
    ...(['debug', 'event', 'giveaway'] as const).map((slot): [string, string | null, boolean] => [
      `channels.${slot}`,
      settings.channels[slot],
      paths.has(`channels.${slot}`),
    ]),
    [
      'earthquake.channelId',
      settings.earthquake.channelId,
      paths.has('earthquake.channelId') || (earthquakeChanged && earthquakeActive),
    ],
  ];
  for (const [, id, changed] of destinations) {
    if (!changed || id === null) continue;
    channels.add(id);
    const channel = await guild.channels.fetch(id, { force: true });
    if (
      !channel ||
      channel.guildId !== guild.id ||
      ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) ||
      !channel
        .permissionsFor(botMember)
        ?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ])
    )
      throw new GuildSettingsError('invalid', 'Destination is unavailable');
  }
  for (const id of channels) {
    const channel = await guild.channels.fetch(id, { force: true });
    if (
      !channel ||
      channel.guildId !== guild.id ||
      !channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)
    )
      throw new GuildSettingsError('invalid', 'Channel is unavailable');
  }
  for (const [path, roleIds] of [
    ['access.roleIds', settings.access.roleIds],
    ['moderationVote.voterRoleIds', settings.moderationVote.voterRoleIds],
    ['threadVote.voterRoleIds', settings.threadVote.voterRoleIds],
    ['announcements.publisherRoleIds', settings.announcements.publisherRoleIds],
    ['threadManagement.claimReviewerRoleIds', settings.threadManagement.claimReviewerRoleIds],
    ['earthquake.roleId', settings.earthquake.roleId ? [settings.earthquake.roleId] : []],
  ] as const) {
    if (
      !paths.has(path) &&
      !(path === 'earthquake.roleId' && earthquakeChanged && earthquakeActive)
    )
      continue;
    for (const id of roleIds) {
      const role = await guild.roles.fetch(id, { force: true });
      if (!role || role.guild.id !== guild.id || id === guild.id)
        throw new GuildSettingsError('invalid', 'Editor role is unavailable');
    }
  }
  if (paths.has('threadManagement.claimReviewerUserIds'))
    for (const id of settings.threadManagement.claimReviewerUserIds) {
      const reviewer = await guild.members
        .fetch({ user: id, force: true })
        .catch((error: unknown) => {
          if (isUnknownMemberError(error)) return null;
          throw error;
        });
      if (!reviewer || reviewer.user.bot)
        throw new GuildSettingsError('invalid', 'Claim reviewer is not a human member');
    }
};

export const createGuildSettings = (
  bot: BaseBot,
  config: SettingsConfig,
  options: Pick<OperatorCapabilities, 'earthquake' | 'profileRotation'> = {},
): GuildSettingsService => {
  const capabilities = capabilitiesOf(config, options);
  return new GuildSettingsService({
    botId: bot.clientId,
    capabilities,
    images: new GuildImageStore(bot.clientId),
    resolveActor: async (identity) => {
      const guild = bot.client.guilds.cache.get(identity.guildId);
      if (!guild) throw new GuildSettingsError('forbidden');
      const member = await currentMember(guild, identity.userId);
      return {
        ...identity,
        manager: isGuildManager(guild.ownerId, identity.userId, member.permissions),
        roleIds: [...member.roles.cache.keys()],
      };
    },
    repo: (guildId) => {
      const repo = bot.getRepos(guildId)?.guildSettings;
      if (!repo) throw new GuildSettingsError('unavailable');
      return repo;
    },
    validateResources: (settings, actor, committed) =>
      validateResources(bot, settings, actor, committed),
  });
};
