import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';
import { executeThreadModeration } from '../shared/moderation';

export default class ThreadAllowAction implements CommandAction {
  public readonly options: CommandOptions = { string: [{ name: 'users', required: true }] };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await executeThreadModeration(interaction, bot, false);
  }
}
