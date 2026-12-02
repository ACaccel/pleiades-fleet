/** One command's `/help` detail page: its notes and every path with its options. */
import { ButtonStyle, ContainerBuilder } from 'discord.js';

import type { Translator } from '../../../core/i18n';
import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  actionButton,
  buttonRow,
  divider,
  joinWithinLimit,
  textBlock,
  type V2TopLevelComponent,
} from '../../../infra/discord/v2';
import type { Command } from '../command';
import { encodeHelpTarget, type HelpBack } from './help-id';
import { visiblePaths, type HelpViewer } from './help-visibility';
import { displayName, isMenu, pathLabel, summary, translate } from './help-presentation';

/** Reserve for the "more subcommands" line. */
const PAGE_RESERVE = 160;
/** A path block needs at least this much room to be worth starting. */
const MIN_PATH_ROOM = 120;

/**
 * One command: its purpose, notes and every path with its options. Paths
 * that do not fit the text limit are replaced by an "N more" line.
 */
export const buildCommandPage = (
  command: Command,
  translator: Translator | undefined,
  viewer: HelpViewer,
  back: HelpBack | undefined,
): V2TopLevelComponent[] => {
  const t = translate(translator);
  const details = t(`replies:help.details.${command.config.name}`);
  const head = [`## ${displayName(command, t)}`, summary(command, t), '', details];
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(...head));
  const paths = isMenu(command) ? [] : visiblePaths(command, viewer);
  if (paths.length > 0) {
    container.addSeparatorComponents(divider());
    let room = V2_MAX_TEXT_LENGTH - head.join('\n').length - PAGE_RESERVE;
    const blocks: string[] = [];
    for (const path of paths) {
      if (room < MIN_PATH_ROOM) break;
      const optionLines = path.options.map(
        (option) =>
          `• \`${option.name}\` (${t(option.required ? 'replies:help.required' : 'replies:help.optional')}) ${t(option.descriptionKey)}`,
      );
      const lead = [
        `**${pathLabel(path, t)}**`,
        t(path.descriptionKey),
        ...(path.adminOnly ? [t('replies:help.admin_only')] : []),
      ].join('\n');
      const options = joinWithinLimit(optionLines, {
        maxLength: Math.max(room - lead.length - 2, 0),
        more: (count) => t('replies:help.more_options', { count }),
      });
      const block = options ? `${lead}\n${options}` : lead;
      blocks.push(block);
      room -= block.length + 2;
    }
    const hidden = paths.length - blocks.length;
    container.addTextDisplayComponents(
      textBlock(
        ...[
          blocks.join('\n\n'),
          ...(hidden > 0 ? [t('replies:help.more_paths', { count: hidden })] : []),
        ],
      ),
    );
  }
  container.addActionRowComponents(
    buttonRow(
      actionButton(
        encodeHelpTarget(
          back === undefined
            ? { kind: 'overview' }
            : { kind: 'category', category: back.category, page: back.page },
        ),
        t('replies:help.back'),
        ButtonStyle.Secondary,
      ),
    ),
  );
  return [container];
};
