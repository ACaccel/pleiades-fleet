/**
 * Who may publish announcements, and whether a post can go to a channel.
 * Both are checked when staff submit and again when the post is published.
 */
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type NewsChannel,
  type TextChannel,
} from 'discord.js';
import type { GuildSettings } from '../../core/guild-settings';
import type { AnnouncementFailure } from '../../persistence/repositories/announcement.repo';

/** Text and announcement channels; the modal's channel picker offers only these. */
export const ANNOUNCEMENT_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
] as const;

export type AnnouncementPermission = 'view' | 'send' | 'attach' | 'mention_everyone';

const FLAGS: Readonly<Record<AnnouncementPermission, bigint>> = {
  view: PermissionFlagsBits.ViewChannel,
  send: PermissionFlagsBits.SendMessages,
  attach: PermissionFlagsBits.AttachFiles,
  mention_everyone: PermissionFlagsBits.MentionEveryone,
};

/**
 * Server owners, members with Manage Server, bot admins and holders of a
 * configured publisher role. Without a settings snapshot only the first
 * three qualify.
 */
export const canPublishAnnouncements = (
  member: GuildMember,
  settings: GuildSettings | undefined,
  isAdmin: (userId: string) => boolean,
): boolean =>
  member.guild.ownerId === member.id ||
  member.permissions.has(PermissionFlagsBits.ManageGuild) ||
  isAdmin(member.id) ||
  (settings?.announcements.publisherRoleIds.some((id) => member.roles.cache.has(id)) ?? false);

type AnnouncementChannel = TextChannel | NewsChannel;

export type TargetCheck =
  | { readonly ok: true; readonly channel: AnnouncementChannel }
  | {
      readonly ok: false;
      readonly failure: AnnouncementFailure;
      readonly missing?: readonly AnnouncementPermission[];
      /** For `role_not_mentionable`: who lacks Mention Everyone. */
      readonly subject?: 'bot' | 'publisher';
    };

export interface TargetRequest {
  readonly channelId: string;
  readonly roleId: string | null;
  readonly hasImage: boolean;
  /** The member whose name the post carries, or who publishes it now. */
  readonly publisher: GuildMember;
}

const fetchChannel = async (guild: Guild, id: string): Promise<AnnouncementChannel | null> => {
  const channel =
    guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
  if (!channel || channel.guildId !== guild.id) return null;
  return channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement
    ? channel
    : null;
};

const missingFor = (
  channel: AnnouncementChannel,
  member: GuildMember,
  needed: readonly AnnouncementPermission[],
): AnnouncementPermission[] => {
  const permissions = channel.permissionsFor(member);
  return needed.filter((name) => permissions?.has(FLAGS[name]) !== true);
};

/**
 * The bot needs View Channel and Send Messages, plus Attach Files for an
 * image; the publisher needs View Channel and Send Messages. A role that
 * is not mentionable pings only with Mention Everyone, which both must
 * hold, so the bot never pings for a member who could not.
 */
export const checkAnnouncementTarget = async (
  guild: Guild,
  request: TargetRequest,
): Promise<TargetCheck> => {
  const channel = await fetchChannel(guild, request.channelId);
  if (!channel) return { ok: false, failure: 'channel_unavailable' };
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!me) return { ok: false, failure: 'bot_permissions', missing: ['view', 'send'] };
  const botMissing = missingFor(channel, me, [
    'view',
    'send',
    ...(request.hasImage ? (['attach'] as const) : []),
  ]);
  if (botMissing.length > 0) return { ok: false, failure: 'bot_permissions', missing: botMissing };
  const publisherMissing = missingFor(channel, request.publisher, ['view', 'send']);
  if (publisherMissing.length > 0)
    return { ok: false, failure: 'publisher_permissions', missing: publisherMissing };
  if (request.roleId !== null) {
    const role =
      request.roleId === guild.id
        ? null
        : (guild.roles.cache.get(request.roleId) ??
          (await guild.roles.fetch(request.roleId).catch(() => null)));
    if (!role) return { ok: false, failure: 'role_unavailable' };
    if (!role.mentionable) {
      const botCannot = missingFor(channel, me, ['mention_everyone']).length > 0;
      const publisherCannot =
        missingFor(channel, request.publisher, ['mention_everyone']).length > 0;
      if (botCannot || publisherCannot)
        return {
          ok: false,
          failure: 'role_not_mentionable',
          missing: ['mention_everyone'],
          subject: botCannot ? 'bot' : 'publisher',
        };
    }
  }
  return { ok: true, channel };
};
