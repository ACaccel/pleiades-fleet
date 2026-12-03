/**
 * What the viewer can see in `/help`: paths without admin-only ones for
 * members, and the category menu built from the categories that remain.
 */
import type { ActionRowBuilder, ContainerBuilder, StringSelectMenuBuilder } from 'discord.js';

import type { Command, CommandCategory } from '../command';
import {
  buildCategoryMenu,
  type HELP_FEATURES_VALUE,
  type HELP_OVERVIEW_VALUE,
} from './category-menu';
import type { HelpFeatureEntry } from './help-features';
import { commandsByCategory, helpPaths, type HelpPath } from './help-model';
import type { BoundTranslate } from '../../../core/i18n';

export interface HelpViewer {
  /** Bot admins also see admin-only paths. */
  readonly isAdmin: boolean;
  /** Automatic features this viewer reads about; none when absent. */
  readonly features?: readonly HelpFeatureEntry[];
}

export const visiblePaths = (command: Command, viewer: HelpViewer): HelpPath[] =>
  helpPaths(command).filter((path) => viewer.isAdmin || !path.adminOnly);

/** The categories the viewer can see, each with its visible commands, in render order. */
export const visibleCommands = (
  handlers: ReadonlyMap<string, Command>,
  viewer: HelpViewer,
): Map<CommandCategory, Command[]> => {
  const visible = new Map<CommandCategory, Command[]>();
  for (const [category, commands] of commandsByCategory(handlers)) {
    const shown = commands.filter((command) => visiblePaths(command, viewer).length > 0);
    if (shown.length > 0) visible.set(category, shown);
  }
  return visible;
};

/** The category menu, with `current` preselected; absent when nothing is visible. */
export const withMenu = (
  container: ContainerBuilder,
  visible: ReadonlyMap<CommandCategory, readonly Command[]>,
  t: BoundTranslate,
  current: CommandCategory | typeof HELP_OVERVIEW_VALUE | typeof HELP_FEATURES_VALUE,
  viewer: HelpViewer,
): ContainerBuilder => {
  const withFeatures = (viewer.features?.length ?? 0) > 0;
  return visible.size === 0 && !withFeatures
    ? container
    : container.addActionRowComponents(
        buildCategoryMenu(
          [...visible.keys()],
          t,
          current,
          withFeatures,
        ) as ActionRowBuilder<StringSelectMenuBuilder>,
      );
};
