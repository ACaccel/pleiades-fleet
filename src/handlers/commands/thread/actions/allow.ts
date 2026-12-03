import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';
import { runThreadUsersAction } from '../shared/users-modal';

/** `/thread allow`: one member from `user`, or up to twenty picked in a form. */
export default class ThreadAllowAction implements CommandAction {
  public readonly options: CommandOptions = { user: [{ name: 'user', required: false }] };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await runThreadUsersAction(interaction, bot, 'allow');
  }
}
