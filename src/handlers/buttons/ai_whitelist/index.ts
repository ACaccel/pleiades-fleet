/**
 * The `/ai whitelist list` panel buttons: paging and **Remove**, which asks
 * for one confirmation in place before deleting the member's settings.
 * Every press rechecks the bot's admin list, as the command does.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '@button';

import { bindTranslator } from '../../../core/i18n';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { requireGuildRepos } from '../../require-guild-repos';
import {
  aiWhitelistPanel,
  decodeAiWhitelistCustomId,
} from '../../commands/ai-shared/whitelist-view';

export default class ai_whitelist extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const t = bindTranslator(bot.translator);
    const action = decodeAiWhitelistCustomId(interaction.customId);
    if (action === undefined) {
      await interaction.reply({
        content: t('replies:ai_whitelist.stale'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!bot.isAdmin(interaction.user.id)) {
      await interaction.reply({
        content: t('errors:permission.admin_only_short'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const repos = await requireGuildRepos(bot, interaction);
    if (repos === null) return;
    try {
      await interaction.deferUpdate();
      let notice: string | undefined;
      if (action.kind === 'confirm') {
        const removed = await repos.userApiSetting.deleteByUserId(action.userId);
        if (!removed.ok) throw removed.error;
        notice = t(removed.value ? 'replies:ai_whitelist.removed' : 'replies:ai_whitelist.not_in', {
          user: `<@${action.userId}>`,
        });
      }
      const docs = await repos.userApiSetting.listAll();
      if (!docs.ok) throw docs.error;
      await interaction.editReply(
        aiWhitelistPanel(t, docs.value, action.page, {
          ...(action.kind === 'remove' ? { confirming: action.userId } : {}),
          ...(notice === undefined ? {} : { notice }),
        }),
      );
    } catch (err) {
      await replyForError(
        interaction,
        bot,
        err,
        'replies:ai_whitelist.failed',
        interaction.guildId,
      );
    }
  }
}
