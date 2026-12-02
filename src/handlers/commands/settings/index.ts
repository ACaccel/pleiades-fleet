import type { AutocompleteInteraction, ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command, type CommandSuggestions } from '../command';
import {
  SETTINGS_FEATURE_OPTION,
  openSettingsPanel,
  settingsEntrySuggestions,
} from '../../../application/guild-settings/interaction';

export default class settings extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'settings',
      category: 'utility',
      guildOnly: true,
      options: {
        string: [{ name: SETTINGS_FEATURE_OPTION, required: false, autocomplete: true }],
      },
    });
  }
  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await openSettingsPanel(interaction, bot);
  }
  public override autocomplete(
    interaction: AutocompleteInteraction,
    bot: BaseBot,
  ): Promise<CommandSuggestions> {
    return settingsEntrySuggestions(interaction, bot);
  }
}
