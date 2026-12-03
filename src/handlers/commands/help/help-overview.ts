/** The overview page of `/help`: tips, the automatic features and the commands by category. */
import { ContainerBuilder, SectionBuilder, ThumbnailBuilder } from 'discord.js';

import { bindTranslator, type Translator } from '../../../core/i18n';
import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  divider,
  joinWithinLimit,
  textBlock,
  type V2TopLevelComponent,
} from '../../../infra/discord/v2';
import type { Command } from '../command';
import { HELP_OVERVIEW_VALUE } from './category-menu';
import { visibleCommands, withMenu, type HelpViewer } from './help-visibility';
import { featureLine } from './help-features-page';
import { displayName, truncate } from './help-presentation';

/** Reserve for the overview's hint, footer and "more" lines. */
const OVERVIEW_RESERVE = 400;
/** Commands whose tip leads the overview when the bot runs them. */
const TIP_COMMANDS = ['settings', 'bug_report'] as const;
/** Longest automatic features block on the overview. */
const FEATURES_MAX = 1000;
/** Em space between a category and its command names; Discord keeps it, unlike repeated spaces. */
const NAME_GAP = '\u2003';

interface OverviewOptions extends HelpViewer {
  /** Display name shown in the title. */
  readonly botName: string;
  readonly botAvatarUrl?: string;
}

/**
 * The overview: tips on where to turn for settings and problems, the
 * automatic features, and one line of command names per category.
 */
export const buildHelpOverview = (
  handlers: ReadonlyMap<string, Command>,
  translator: Translator,
  options: OverviewOptions,
): V2TopLevelComponent[] => {
  const t = bindTranslator(translator);
  const loaded = new Set([...handlers.values()].map((command) => command.config.name));
  const head = [
    `## ${options.botName} · ${t('replies:help.title')}`,
    ...TIP_COMMANDS.filter((name) => loaded.has(name)).map((name) =>
      t(`replies:help.tips.${name}`),
    ),
  ];
  const container = new ContainerBuilder().setAccentColor(EMBED_COLORS.info);
  if (options.botAvatarUrl === undefined) container.addTextDisplayComponents(textBlock(...head));
  else
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(textBlock(...head))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(options.botAvatarUrl)),
    );
  let room = V2_MAX_TEXT_LENGTH - head.join('\n').length - OVERVIEW_RESERVE;

  const features = options.features ?? [];
  if (features.length > 0) {
    const block = truncate(
      [
        `**${t('replies:help.features_title')}**`,
        `-# ${t('replies:help.features_hint')}`,
        ...features.map((entry) => featureLine(entry, t)),
      ].join('\n'),
      FEATURES_MAX,
    );
    container.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(block));
    room -= block.length;
  }

  const visible = visibleCommands(handlers, options);
  container.addSeparatorComponents(divider());
  if (visible.size === 0) {
    container.addTextDisplayComponents(textBlock(t('replies:help.category_empty')));
    return [withMenu(container, visible, t, HELP_OVERVIEW_VALUE, options)];
  }
  let commandCount = 0;
  const lines: string[] = [];
  for (const [category, commands] of visible) {
    commandCount += commands.length;
    const names = commands.map((command) => `\`${displayName(command, t)}\``).join(' ');
    lines.push(`**${t(`replies:help.category.${category}`)}**${NAME_GAP}${names}`);
  }
  container.addTextDisplayComponents(
    textBlock(
      joinWithinLimit(lines, {
        maxLength: Math.max(room, 0),
        more: (count) => t('replies:help.more_categories', { count }),
      }),
      '',
      `-# ${t('replies:help.usage_hint')}`,
      `-# ${t('replies:help.footer', { count: commandCount })}`,
    ),
  );
  return [withMenu(container, visible, t, HELP_OVERVIEW_VALUE, options)];
};
