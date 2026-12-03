import type { StringSelectMenuInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { SSMHandler } from '@select-menu';

import { v2Edit } from '../../../infra/discord/v2';
import type { CommandCategory } from '../../commands/command';
import { buildCategoryPage } from '../../commands/help/help-category-page';
import { HELP_FEATURES_VALUE, HELP_OVERVIEW_VALUE } from '../../commands/help/category-menu';
import { buildFeaturesPage } from '../../commands/help/help-features-page';
import { CATEGORY_ORDER } from '../../commands/help/help-model';
import { helpViewerOf } from '../../commands/help/help-viewer';
import { helpOverviewPayload } from '../../commands/help/overview-payload';

/**
 * The `/help` menu: swap the page for the overview, the automatic features
 * or a category. The overview is ephemeral, so whoever picks is the member
 * who asked.
 */
export default class help_category extends SSMHandler {
  public override async execute(
    interaction: StringSelectMenuInteraction,
    bot: BaseBot,
  ): Promise<void> {
    const chosen = interaction.values[0];
    const category = CATEGORY_ORDER.find((candidate) => candidate === chosen) as
      CommandCategory | undefined;
    if (chosen !== HELP_OVERVIEW_VALUE && chosen !== HELP_FEATURES_VALUE && category === undefined)
      return;
    const viewer = helpViewerOf(bot, interaction);
    if (category !== undefined) {
      await interaction.update(
        v2Edit(buildCategoryPage(bot.commandHandlers, bot.translator, category, viewer)),
      );
      return;
    }
    await interaction.update(
      chosen === HELP_FEATURES_VALUE
        ? v2Edit(buildFeaturesPage(bot.commandHandlers, bot.translator, viewer))
        : helpOverviewPayload(bot, interaction.client.user, viewer),
    );
  }
}
