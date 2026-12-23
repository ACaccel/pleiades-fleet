import type { ModalSubmitInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ModalHandler } from '../modal-handler';
import { handleAnnounceInteraction } from '../../announce-shared/interaction';

export default class announce extends ModalHandler {
  public override async execute(interaction: ModalSubmitInteraction, bot: BaseBot): Promise<void> {
    await handleAnnounceInteraction(interaction, bot);
  }
}
