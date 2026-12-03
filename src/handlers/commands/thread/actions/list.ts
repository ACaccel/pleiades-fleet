import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction } from '../../command';
import { executeThreadModeration } from '../shared/moderation';

export default class ThreadListAction implements CommandAction {
  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await executeThreadModeration(interaction, bot, 'list');
  }
}
