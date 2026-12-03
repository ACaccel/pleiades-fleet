/**
 * Page buttons of the private `/role temp list` message. Each press checks
 * that the presser opened the list, then re-reads the active roles, so a
 * page reflects roles created or expired since.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '../button-handler';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { buildTempRoleList, decodeTempListId } from '../../commands/role/shared/temp-list-view';

export default class temp_role_list extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const refuse = (key: string): Promise<unknown> =>
      interaction.reply({ content: bot.t(key), flags: MessageFlags.Ephemeral });
    const page = decodeTempListId(interaction.customId);
    const repo = interaction.guildId === null ? undefined : bot.getRepos(interaction.guildId);
    if (page === undefined || interaction.guildId === null) {
      await refuse('replies:temp_role.list_stale');
      return;
    }
    if (interaction.message.interactionMetadata?.user.id !== interaction.user.id) {
      await refuse('replies:temp_role.list_not_yours');
      return;
    }
    if (repo === undefined) {
      await refuse('errors:db.not_found');
      return;
    }
    try {
      await interaction.deferUpdate();
      const result = await repo.tempRole.listAll();
      if (!result.ok) throw result.error;
      await interaction.editReply(buildTempRoleList(bot.t, result.value, page));
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:temp_role.failed',
        interaction.guildId,
        {
          followUpOnButton: true,
        },
      );
    }
  }
}
