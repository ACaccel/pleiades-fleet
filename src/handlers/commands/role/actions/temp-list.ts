import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction } from '../../command';

import { requireGuildRepos } from '../../../require-guild-repos';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { buildTempRoleList } from '../shared/temp-list-view';

/** `/role temp list`: every active temp role, soonest expiry first, in one private message. */
export default class RoleTempListAction implements CommandAction {
  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const repos = await requireGuildRepos(bot, interaction);
      if (repos === null) return;
      const result = await repos.tempRole.listAll();
      if (!result.ok) throw result.error;
      await interaction.editReply(buildTempRoleList(bot.t, result.value, 0));
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:temp_role.failed', interaction.guildId);
    }
  }
}
