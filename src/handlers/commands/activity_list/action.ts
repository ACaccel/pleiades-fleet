import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '../command';

import { bindTranslator } from '../../../core/i18n';
import { requireGuildRepos } from '../../require-guild-repos';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { v2Edit } from '../../../infra/discord/v2';
import { renderActivityList } from '../activity-shared/list-view';

/**
 * `/activity list`: open activities in channels the member can see,
 * soonest deadline first, paged in place by the reply's buttons.
 */
export default class activity_list extends Command {
  constructor() {
    super();
    this.setConfig({ name: 'activity_list', category: 'events', guildOnly: true });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const guild = interaction.guild;
      const repos = await requireGuildRepos(bot, interaction);
      if (repos === null || guild === null) return;
      const result = await repos.activity.listAll();
      if (!result.ok) throw result.error;
      await interaction.editReply(
        v2Edit(
          renderActivityList(
            guild,
            interaction.user.id,
            result.value,
            0,
            bindTranslator(bot.translator),
          ),
        ),
      );
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:activity.failed', interaction.guildId);
    }
  }
}
