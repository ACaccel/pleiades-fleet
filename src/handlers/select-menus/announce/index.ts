import type { StringSelectMenuInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { SSMHandler } from '../ssm-handler';
import { handleAnnounceInteraction } from '../../announce-shared/interaction';

export default class announce extends SSMHandler {
  public override async execute(
    interaction: StringSelectMenuInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await handleAnnounceInteraction(interaction, bot);
  }
}
