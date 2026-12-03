import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { buildGiveawayModal } from '../shared/build-giveaway-modal';

export default class GiveawayCreateAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [
      {
        name: 'destination',
        required: false,
        choices: [{ value: 'current' }, { value: 'configured' }],
      },
    ],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    const useConfiguredChannel = interaction.options.getString('destination') === 'configured';
    await interaction.showModal(buildGiveawayModal(bot.translator, useConfiguredChannel));
  }
}
