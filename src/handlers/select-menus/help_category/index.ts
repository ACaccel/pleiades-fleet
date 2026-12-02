import type { StringSelectMenuInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { SSMHandler } from '@select-menu';

import { v2Edit } from '../../../infra/discord/v2';
import type { CommandCategory } from '../../commands/command';
import { buildCategoryPage } from '../../commands/help/help-category-page';
import { HELP_OVERVIEW_VALUE } from '../../commands/help/category-menu';
import { CATEGORY_ORDER } from '../../commands/help/help-model';
import { helpOverviewPayload } from '../../commands/help/overview-payload';

/** The `/help` category menu: swap the page for the chosen category or the overview. */
export default class help_category extends SSMHandler {
  public override async execute(
    interaction: StringSelectMenuInteraction,
    bot: BaseBot,
  ): Promise<void> {
    const chosen = interaction.values[0];
    if (chosen === HELP_OVERVIEW_VALUE) {
      await interaction.update(
        helpOverviewPayload(bot, interaction.client.user, bot.isAdmin(interaction.user.id)),
      );
      return;
    }
    const category = CATEGORY_ORDER.find((candidate) => candidate === chosen) as
      | CommandCategory
      | undefined;
    if (category === undefined) return;
    // The overview is ephemeral, so whoever picks is the member who asked.
    await interaction.update(
      v2Edit(
        buildCategoryPage(bot.commandHandlers, bot.translator, category, {
          isAdmin: bot.isAdmin(interaction.user.id),
        }),
      ),
    );
  }
}
