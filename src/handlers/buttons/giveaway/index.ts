import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '@button';

import { toggleGiveawayEntry } from '../../../application/giveaway/giveaway';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { buildGiveawayDepsFromBot } from '../../commands/giveaway-shared/deps-from-bot';

/**
 * The giveaway card's entry button: the first press enters, the next
 * withdraws. The answer is private; the card shows the new count.
 */
export default class giveaway extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const guildId = interaction.guildId;
      const outcome =
        guildId === null
          ? 'ended'
          : await toggleGiveawayEntry(
              buildGiveawayDepsFromBot(bot),
              guildId,
              interaction.message.id,
              interaction.user.id,
            );
      await interaction.editReply({
        content: bot.translator?.t(`replies:giveaway.entry_${outcome}`) ?? '',
      });
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:giveaway.failed', interaction.guildId);
    }
  }
}
