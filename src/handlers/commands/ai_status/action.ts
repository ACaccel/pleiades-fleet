import type { ChatInputCommandInteraction } from 'discord.js';
import { MessageFlags } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '../command';

import { requireGuildRepos } from '../../require-guild-repos';

import { effectiveModel, parseAiPolicy } from '../../../application/ai/policy';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { v2Edit } from '../../../infra/discord/v2';
import { bindTranslator } from '../../../core/i18n';
import { aiSettingsContainer } from '../ai-shared/settings-view';

export default class ai_status extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'ai_status',
      category: 'ai',
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const userId = interaction.user.id;
    const repos = await requireGuildRepos(bot, interaction);
    if (repos === null) return;

    try {
      // A repo `err` is re-thrown into the surrounding catch.
      const docResult = await repos.userApiSetting.findByUserId(userId);
      if (!docResult.ok) throw docResult.error;
      const doc = docResult.value;

      if (!doc) {
        await interaction.editReply({
          content: bot.translator?.t('errors:ai.not_whitelisted') ?? '',
        });
        return;
      }

      const t = bindTranslator(bot.translator);
      const used = effectiveModel(parseAiPolicy(bot.config), doc);
      await interaction.editReply(
        v2Edit([
          aiSettingsContainer(t, doc, {
            heading: t('replies:ai_status.title'),
            userId,
            // Admins are exempt from the allowlist, so their choice never falls back.
            ...(used.fellBack && !bot.isAdmin(userId)
              ? { fallback: { provider: used.provider, model: used.model } }
              : {}),
          }),
        ]),
      );
    } catch (err) {
      await replyForError(interaction, bot, err, 'replies:ai_status.failed', interaction.guildId);
    }
  }
}
