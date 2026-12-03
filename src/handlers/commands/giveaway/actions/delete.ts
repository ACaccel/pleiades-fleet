import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction } from '../../command';
import { handleGiveawayDeletePrompt } from '../shared/delete';

export default class GiveawayDeleteAction implements CommandAction {
  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    // Instead of asking for a message id, present the guild's active
    // giveaways as a select menu; the `giveaway_delete` select
    // handler performs the deletion on selection.
    await handleGiveawayDeletePrompt(interaction, bot);
  }
}
