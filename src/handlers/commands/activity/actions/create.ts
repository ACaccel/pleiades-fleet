import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { getOptionalString } from '../../../../infra/discord/options';
import { buildActivityModal } from '../shared/build-modal';

/** `/activity create`: open the form; posting happens on submit. */
export default class ActivityCreateAction implements CommandAction {
  public readonly options: CommandOptions = { role: [{ name: 'role', required: false }] };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.showModal(
      buildActivityModal(bot.translator, getOptionalString(interaction, 'role')),
    );
  }
}
