/** The overview page of `/help`: the intro and one line per command, grouped by category. */
import { ContainerBuilder, SectionBuilder, ThumbnailBuilder } from 'discord.js';

import type { Translator } from '../../../core/i18n';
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
import { displayName, summary, translate, truncate } from './help-presentation';

/** Reserve for the overview's own "more" line and the footer. */
const OVERVIEW_RESERVE = 160;
/** Longest personality intro shown; the overview's command lines get the rest. */
const INTRO_MAX = 1200;
/** A category needs at least this much room to be worth starting. */
const MIN_CATEGORY_ROOM = 120;

interface OverviewOptions extends HelpViewer {
  /** Display name shown in the title. */
  readonly botName: string;
  readonly botAvatarUrl?: string;
  /** Personality intro (from `bot.helpMessage`); empty falls back to a generic line. */
  readonly intro: string;
}

/** The overview: the intro, one line per command grouped by category, and the category menu. */
export const buildHelpOverview = (
  handlers: ReadonlyMap<string, Command>,
  translator: Translator | undefined,
  options: OverviewOptions,
): V2TopLevelComponent[] => {
  const t = translate(translator);
  const intro = truncate(options.intro.trim() || t('replies:help.intro_fallback'), INTRO_MAX);
  const title = `## ${options.botName} · ${t('replies:help.title')}`;
  const head = [title, intro, t('replies:help.usage_hint')];
  const container = new ContainerBuilder().setAccentColor(EMBED_COLORS.info);
  if (options.botAvatarUrl === undefined) container.addTextDisplayComponents(textBlock(...head));
  else
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(textBlock(...head))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(options.botAvatarUrl)),
    );
  container.addSeparatorComponents(divider());

  const visible = visibleCommands(handlers, options);
  let commandCount = 0;
  let hidden = 0;
  let room = V2_MAX_TEXT_LENGTH - head.join('\n').length - OVERVIEW_RESERVE;
  for (const [category, commands] of visible) {
    commandCount += commands.length;
    const heading = `**${t(`replies:help.category.${category}`)}**`;
    const lines = commands.map(
      (command) => `\`${displayName(command, t)}\` ${summary(command, t)}`,
    );
    // Not even one line fits: count the category as hidden instead of starting it.
    if (room < heading.length + MIN_CATEGORY_ROOM) {
      hidden += commands.length;
      continue;
    }
    const body = joinWithinLimit(lines, {
      maxLength: room - heading.length - 1,
      more: (count) => t('replies:help.more_commands', { count }),
    });
    container.addTextDisplayComponents(textBlock(heading, body));
    room -= heading.length + body.length + 2;
  }
  if (visible.size === 0)
    container.addTextDisplayComponents(textBlock(t('replies:help.category_empty')));
  else {
    const footer = t('replies:help.footer', { count: commandCount });
    container.addTextDisplayComponents(
      textBlock(
        ...(hidden > 0 ? [t('replies:help.more_commands', { count: hidden })] : []),
        `-# ${footer}`,
      ),
    );
  }
  return [withMenu(container, visible, t, HELP_OVERVIEW_VALUE)];
};
