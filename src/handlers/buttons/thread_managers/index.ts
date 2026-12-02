/**
 * Page buttons of the private `/thread manager list` panel. Each press
 * rechecks the bot's admin list and that the presser opened the panel, then
 * re-reads the assignments, so a stale page reflects grants made since.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '../button-handler';

import { bindTranslator } from '../../../core/i18n';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { ThreadManagementError, requireThreadRepo } from '../../thread-management-common';
import {
  buildManagerListReply,
  decodeThreadManagersId,
  loadManagerAssignments,
} from '../../thread-manager-list-view';

export default class thread_managers extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const t = bindTranslator(bot.translator);
    const refuse = (key: string): Promise<unknown> =>
      interaction.reply({
        content: t(`replies:thread_moderation.${key}`),
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      });
    const target = decodeThreadManagersId(interaction.customId);
    if (target === undefined || interaction.guild === null) {
      await refuse('list_stale');
      return;
    }
    if (interaction.message.interactionMetadata?.user.id !== interaction.user.id) {
      await refuse('list_forbidden');
      return;
    }
    if (!bot.isAdmin(interaction.user.id)) {
      await refuse('manager_admin_only');
      return;
    }
    try {
      await interaction.deferUpdate();
      const repo = requireThreadRepo(bot, interaction.guild.id);
      const list = await loadManagerAssignments(bot, repo, interaction.guild, target.threadId);
      await interaction.editReply(buildManagerListReply(t, list, target.page));
    } catch (error) {
      if (error instanceof ThreadManagementError) {
        await interaction.followUp({
          content: t(`replies:thread_moderation.${error.key}`),
          allowedMentions: { parse: [] },
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await replyForError(
        interaction,
        bot,
        error,
        'replies:thread_moderation.claim_failed',
        interaction.guildId,
      );
    }
  }
}
