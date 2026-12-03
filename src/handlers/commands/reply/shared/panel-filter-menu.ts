/**
 * The `/reply list` panel's type menu, routed to
 * `select-menus/reply_panel_filter`. Its options switch between all
 * entries, keyword replies and random replies; a panel opened on one
 * keyword also lists that keyword, preselected.
 */
import {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import type { ReplyFilter } from '../../../../persistence/repositories/reply.repo';
import { isKeywordFilter, type EncodedFilter } from './panel-state';

const REPLY_PANEL_FILTER_MENU = 'reply_panel_filter';
/** Discord's maximum select option label length. */
const LABEL_MAX = 100;

const clip = (text: string): string =>
  text.length <= LABEL_MAX ? text : `${text.slice(0, LABEL_MAX - 1)}…`;

export const buildFilterMenu = (
  t: BoundTranslate,
  filter: ReplyFilter,
  encoded: EncodedFilter,
): ActionRowBuilder<StringSelectMenuBuilder> => {
  const option = (label: string, value: EncodedFilter): StringSelectMenuOptionBuilder =>
    new StringSelectMenuOptionBuilder()
      .setLabel(clip(label))
      .setValue(value)
      .setDefault(value === encoded);
  const options = [
    option(t('replies:reply_panel.filter_all'), 'all'),
    option(t('replies:reply_panel.filter_keyword'), 'keyword'),
    option(t('replies:reply_panel.filter_random'), 'random'),
  ];
  if (isKeywordFilter(encoded) && filter.type === 'keyword' && filter.input !== undefined)
    options.push(option(t('replies:reply_panel.filter_one', { keyword: filter.input }), encoded));
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(REPLY_PANEL_FILTER_MENU).addOptions(options),
  );
};
