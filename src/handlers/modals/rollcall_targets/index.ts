/** `/activity rollcall` form submit: call the chosen members and roles' members. */
import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ModalHandler } from '@modal';

import { replyForError } from '../../../infra/discord/reply-for-error';
import {
  readRollCallOffset,
  readRollCallSelection,
} from '../../commands/activity/shared/rollcall-modal';
import { startRollCallFor } from '../../commands/activity/shared/rollcall-start';

export default class rollcall_targets extends ModalHandler {
  public override async execute(interaction: ModalSubmitInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const offset = readRollCallOffset(interaction.customId);
      const selection = readRollCallSelection(interaction.fields);
      if (offset === null || selection === undefined) {
        await interaction.editReply({ content: bot.t('replies:roll_call.invalid_form') });
        return;
      }
      await startRollCallFor(interaction, bot, selection, offset);
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:roll_call.failed', interaction.guildId);
    }
  }
}
