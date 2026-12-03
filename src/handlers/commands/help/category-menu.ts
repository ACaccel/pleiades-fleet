import {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';

import type { CommandCategory } from '../command';
import { truncate } from './help-presentation';

/** Custom ID of the overview's category menu, routed to `select-menus/help_category`. */
const HELP_CATEGORY_MENU = 'help_category';

/** Menu value that returns from a category page to the overview. */
export const HELP_OVERVIEW_VALUE = 'overview';

/** Menu value of the automatic features page. */
export const HELP_FEATURES_VALUE = 'features';

/** Discord's maximum select option label length. */
const LABEL_MAX = 100;

/**
 * The overview entry first, the automatic features when the viewer has any,
 * then each category that has commands for the viewer; `current` is
 * preselected so the menu shows where the reader is.
 */
export const buildCategoryMenu = (
  categories: readonly CommandCategory[],
  t: (key: string) => string,
  current: string = HELP_OVERVIEW_VALUE,
  withFeatures = false,
): ActionRowBuilder<StringSelectMenuBuilder> => {
  const option = (label: string, value: string): StringSelectMenuOptionBuilder =>
    new StringSelectMenuOptionBuilder()
      .setLabel(truncate(label, LABEL_MAX))
      .setValue(value)
      .setDefault(value === current);
  const select = new StringSelectMenuBuilder()
    .setCustomId(HELP_CATEGORY_MENU)
    .setPlaceholder(t('replies:help.select_placeholder'))
    .addOptions(
      option(t('replies:help.overview_option'), HELP_OVERVIEW_VALUE),
      ...(withFeatures ? [option(t('replies:help.features_option'), HELP_FEATURES_VALUE)] : []),
      ...categories.map((category) => option(t(`replies:help.category.${category}`), category)),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
};
