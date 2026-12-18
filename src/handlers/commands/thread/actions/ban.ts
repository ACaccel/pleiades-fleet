import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';
import { BAN_DURATION_MAX_LENGTH } from '../shared/ban-duration';
import { runThreadUsersAction } from '../shared/users-modal';

/**
 * `/thread ban`: one member from `user`, or up to twenty picked in a form.
 * `duration` makes the ban end by itself; without it the ban is permanent.
 */
export default class ThreadBanAction implements CommandAction {
  public readonly options: CommandOptions = {
    user: [{ name: 'user', required: false }],
    string: [{ name: 'duration', required: false, maxLength: BAN_DURATION_MAX_LENGTH }],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await runThreadUsersAction(interaction, bot, 'ban');
  }
}
