/**
 * **Show full prompt** beside a shortened system prompt: sends the member's
 * current prompt privately. Only the member the panel belongs to may press it.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '@button';

import { bindTranslator } from '../../../core/i18n';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { requireGuildRepos } from '../../require-guild-repos';
import {
  aiFullPromptMessage,
  decodeAiPromptCustomId,
} from '../../commands/ai-shared/settings-view';

export default class ai_prompt extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const t = bindTranslator(bot.translator);
    const owner = decodeAiPromptCustomId(interaction.customId);
    if (owner !== interaction.user.id) {
      await interaction.reply({
        content: t('replies:ai_status.prompt_not_yours'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const repos = await requireGuildRepos(bot, interaction);
    if (repos === null) return;
    try {
      const doc = await repos.userApiSetting.findByUserId(owner);
      if (!doc.ok) throw doc.error;
      if (doc.value === undefined) {
        await interaction.reply({
          content: t('errors:ai.not_whitelisted'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const message = aiFullPromptMessage(t, doc.value.system_prompt ?? '');
      await interaction.reply({
        ...message,
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
      });
    } catch (err) {
      await replyForError(interaction, bot, err, 'replies:ai_status.failed', interaction.guildId);
    }
  }
}
