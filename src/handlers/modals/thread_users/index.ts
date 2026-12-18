/** `/thread ban` and `/thread allow` form submit: apply the action to the chosen members. */
import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ModalHandler } from '@modal';

import { executeThreadModeration } from '../../commands/thread/shared/moderation';
import { readThreadUsersModal } from '../../commands/thread/shared/users-modal';

export default class thread_users extends ModalHandler {
  public override async execute(interaction: ModalSubmitInteraction, bot: BaseBot): Promise<void> {
    const submitted = readThreadUsersModal(interaction.customId, interaction.fields);
    if (submitted === undefined) {
      await interaction.reply({
        content: bot.t('replies:thread_moderation.invalid_users'),
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await executeThreadModeration(
      interaction,
      bot,
      submitted.action === 'ban',
      submitted.userIds,
      submitted.duration,
    );
  }
}
