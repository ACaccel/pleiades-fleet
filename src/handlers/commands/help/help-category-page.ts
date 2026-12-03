/** One `/help` category: a section per command with a details button, paged in place. */
import { ContainerBuilder, SectionBuilder } from 'discord.js';

import { bindTranslator, type Translator } from '../../../core/i18n';
import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import {
  actionButton,
  divider,
  pageControls,
  pageWindow,
  textBlock,
  type V2TopLevelComponent,
} from '../../../infra/discord/v2';
import type { Command, CommandCategory } from '../command';
import { HELP_OVERVIEW_VALUE } from './category-menu';
import { encodeHelpTarget } from './help-id';
import { visibleCommands, withMenu, type HelpViewer } from './help-visibility';
import { displayName, summary, truncate } from './help-presentation';

/** Commands per category page: each is a section of three components, plus the page chrome. */
export const HELP_PAGE_SIZE = 8;

/**
 * One category: a section per command with a details button, paged in
 * place. An out-of-range page clamps, so a stale button lands on the last.
 */
export const buildCategoryPage = (
  handlers: ReadonlyMap<string, Command>,
  translator: Translator,
  category: CommandCategory,
  viewer: HelpViewer,
  page = 0,
): V2TopLevelComponent[] => {
  const t = bindTranslator(translator);
  const visible = visibleCommands(handlers, viewer);
  const commands = visible.get(category) ?? [];
  const window = pageWindow(commands, page, HELP_PAGE_SIZE);
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        `## ${t(`replies:help.category.${category}`)}`,
        `-# ${t('replies:help.detail_hint')}`,
      ),
    )
    .addSeparatorComponents(divider());
  if (commands.length === 0)
    container.addTextDisplayComponents(textBlock(t('replies:help.category_empty')));
  for (const command of window.items)
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          textBlock(`**${displayName(command, t)}**`, truncate(summary(command, t), 300)),
        )
        .setButtonAccessory(
          actionButton(
            encodeHelpTarget({
              kind: 'command',
              name: command.config.name,
              back: { category, page: window.page },
            }),
            t('replies:help.details_button'),
          ),
        ),
    );
  const controls = pageControls({
    page: window.page,
    pageCount: window.pageCount,
    customId: (target) => encodeHelpTarget({ kind: 'category', category, page: target }),
  });
  if (controls) container.addActionRowComponents(controls);
  return [
    withMenu(container, visible, t, commands.length === 0 ? HELP_OVERVIEW_VALUE : category, viewer),
  ];
};
