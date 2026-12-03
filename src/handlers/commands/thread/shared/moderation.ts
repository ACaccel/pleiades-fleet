import {
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { canManageThread } from '../../../thread-shared/moderation-access';
import { buildThreadListReply } from '../../../thread-shared/list-view';
import { logError } from '@core/logger';
import { replyForError } from '../../../../infra/discord/reply-for-error';

/** Members one ban or allow may name, as the form's user select allows. */
export const MAX_THREAD_USERS = 20;

/**
 * Ban or allow `userIds` in the invoking thread, or list its bans. Shared by
 * the `/thread` actions and the member form they open; every answer is private.
 */
export const executeThreadModeration = async (
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  bot: BaseBot,
  blocked: boolean | 'list',
  userIds: readonly string[] = [],
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = async (key: string, count?: number): Promise<void> => {
    await interaction.editReply({
      content: bot.t(`replies:thread_moderation.${key}`, { count: count ?? 0 }),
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
    const result =
      bot.isAdmin(interaction.user.id) || thread.ownerId === interaction.user.id
        ? await repos.threadModeration.setBlocked(bot.clientId, thread.id, userIds, blocked, now)
        : await repos.threadModeration.setBlocked(
            bot.clientId,
            thread.id,
            userIds,
            blocked,
            now,
            interaction.user.id,
          );
    if (!result.ok) throw result.error;
    await reply(blocked ? 'banned' : 'allowed', userIds.length);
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

const listThreadRestrictions = async (
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  bot: BaseBot,
  guildId: string,
  threadId: string,
): Promise<void> => {
  const reply = async (content: string): Promise<void> => {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  };
  const repos = bot.getRepos(guildId);
  if (!repos) {
    await reply(bot.t('replies:thread_moderation.unavailable'));
    return;
  }
  const result = await repos.threadModeration.listBlocked(bot.clientId, threadId, Date.now());
  if (!result.ok) throw result.error;
  await interaction.editReply(
    buildThreadListReply(bot, threadId, interaction.user.id, result.value, 1),
  );
};
