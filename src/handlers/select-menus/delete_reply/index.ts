/**
 * The retired `/reply delete` select menu. Private menus posted before the
 * `/reply list` panel replaced it can still be used until their client
 * session ends, so the prefix answers privately that the menu is stale.
 */
import { MessageFlags, type StringSelectMenuInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { SSMHandler } from '@select-menu';

export default class delete_reply extends SSMHandler {
  public override async execute(
    interaction: StringSelectMenuInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.reply({
      content: bot.t('replies:reply_panel.stale'),
      flags: MessageFlags.Ephemeral,
    });
  }
}
