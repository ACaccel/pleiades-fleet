import type { ChatInputCommandInteraction } from 'discord.js';
import { MessageFlags } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '../command';

import { requireGuildRepos } from '../../require-guild-repos';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { bindTranslator } from '../../../core/i18n';
import { aiWhitelistPanel } from '../ai-shared/whitelist-view';
export default class ai_whitelist_list extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'ai_whitelist_list',
      category: 'ai',
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!bot.isAdmin(interaction.user.id)) {
      await interaction.editReply({
        content: bot.translator?.t('errors:permission.admin_only_short') ?? '',
      });
      return;
    }
    const repos = await requireGuildRepos(bot, interaction);
    if (repos === null) return;

    try {
      // A repo `err` is re-thrown into the surrounding catch.
      const docsResult = await repos.userApiSetting.listAll();
      if (!docsResult.ok) throw docsResult.error;
      await interaction.editReply(
        aiWhitelistPanel(bindTranslator(bot.translator), docsResult.value, 0),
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
