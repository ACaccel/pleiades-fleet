import type { ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '../button-handler';
import { handleAnnounceInteraction } from '../../announce-shared/interaction';

export default class announce extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    await handleAnnounceInteraction(interaction, bot);
  }
}
