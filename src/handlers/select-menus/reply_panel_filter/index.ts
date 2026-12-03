/**
 * The `/reply list` panel's type menu: shows all entries, keyword replies
 * or random replies from the first page.
 */
import type { StringSelectMenuInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { SSMHandler } from '@select-menu';

import { isPanelFilter } from '../../commands/reply/shared/panel-state';
import { respondToPanelPress } from '../../commands/reply/shared/panel-respond';

export default class reply_panel_filter extends SSMHandler {
  public override async execute(
    interaction: StringSelectMenuInteraction,
    bot: BaseBot,
  ): Promise<void> {
    const chosen = interaction.values[0];
    await respondToPanelPress(
      interaction,
      bot,
      chosen !== undefined && isPanelFilter(chosen)
        ? async () => ({ filter: chosen, page: 0 })
        : undefined,
    );
  }
}
