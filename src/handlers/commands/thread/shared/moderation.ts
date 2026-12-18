import {
  MessageFlags,
  PermissionFlagsBits,
  TimestampStyles,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { canManageThread } from '../../../thread-shared/moderation-access';
import { logError } from '@core/logger';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { timeWithRelative } from '../../../../application/moderation-vote/vote-card';
import { MAX_THREAD_BAN_MINUTES, readBanMinutes } from './ban-duration';
import { listThreadRestrictions } from './list-restrictions';

/** Members one ban or allow may name, as the form's user select allows. */
export const MAX_THREAD_USERS = 20;

/**
 * Ban or allow `userIds` in the invoking thread, or list its bans. Shared by
 * the `/thread` actions and the member form they open; every answer is private.
 * A ban with a `duration` such as `1h30m` ends by itself and takes the place
 * of the members' existing bans; without one it is permanent.
 */
export const executeThreadModeration = async (
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  bot: BaseBot,
  blocked: boolean | 'list',
  userIds: readonly string[] = [],
  duration = '',
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = async (key: string, params?: Record<string, string | number>): Promise<void> => {
    await interaction.editReply({
      content: bot.t(`replies:thread_moderation.${key}`, { count: 0, ...params }),
      allowedMentions: { parse: [] },
    });
  };
  try {
    if (!bot.threadModerationEnabled) {
      await reply('disabled');
      return;
    }
    if (!interaction.guild || !interaction.channel?.isThread()) {
      await reply('thread_only');
      return;
    }
    // Refresh the owner before authorizing; cached thread metadata can be stale.
    const thread = await interaction.channel.fetch();
    const repos = bot.getRepos(interaction.guild.id);
    if (repos === undefined) {
      await reply('unavailable');
      return;
    }
    if (!(await canManageThread(bot, interaction.guild.id, thread, interaction.user.id))) {
      await reply('forbidden');
      return;
    }
    if (blocked === 'list') {
      await listThreadRestrictions(interaction, bot, interaction.guild.id, thread.id);
      return;
    }
    if (userIds.length === 0 || userIds.length > MAX_THREAD_USERS) {
      await reply('invalid_users');
      return;
    }
    const minutes =
      blocked && duration.trim() !== ''
        ? readBanMinutes(duration, MAX_THREAD_BAN_MINUTES)
        : undefined;
    if (blocked && duration.trim() !== '' && minutes === undefined) {
      await reply('invalid_duration');
      return;
    }
    if (blocked) {
      const me = await interaction.guild.members.fetchMe();
      if (
        !thread
          .permissionsFor(me)
          ?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageMessages])
      ) {
        await reply('missing_permissions');
        return;
      }
      for (const userId of userIds) {
        if (userId === thread.ownerId || bot.isAdmin(userId) || userId === bot.clientId) {
          await reply('protected_user');
          return;
        }
        const manager = await repos.threadModeration.isManager(bot.clientId, thread.id, userId);
        if (!manager.ok) throw manager.error;
        if (manager.value) {
          await reply('protected_user');
          return;
        }
        const member = await interaction.guild.members.fetch({ user: userId, force: true });
        if (member.user.bot) {
          await reply('protected_user');
          return;
        }
      }
    }
    const now = Date.now();
    // A delegated manager's write is rechecked against their grant; owners and admins need none.
    const actor: readonly [] | readonly [string] =
      bot.isAdmin(interaction.user.id) || thread.ownerId === interaction.user.id
        ? []
        : [interaction.user.id];
    const target = [bot.clientId, thread.id, userIds] as const;
    const until = minutes === undefined ? undefined : now + minutes * 60_000;
    const result =
      until === undefined
        ? await repos.threadModeration.setBlocked(...target, blocked, now, ...actor)
        : await repos.threadModeration.setBlockedUntil(...target, until, now, ...actor);
    if (!result.ok) throw result.error;
    if (until === undefined) await reply(blocked ? 'banned' : 'allowed', { count: userIds.length });
    else
      await reply('banned_until', {
        count: userIds.length,
        until: timeWithRelative(until, TimestampStyles.LongDateShortTime),
      });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 10007) {
      logError(bot.logger, interaction.guildId, error);
      await reply('unknown_member');
      return;
    }
    await replyForError(
      interaction,
      bot,
      error,
      blocked === 'list'
        ? 'replies:thread_moderation.list_failed'
        : 'replies:thread_moderation.failed',
      interaction.guildId,
    );
  }
};
