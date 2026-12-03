/**
 * The private `/reply list` panel: one container holding a type menu and a
 * page of entries, each with its type, creator and creation time, and a
 * Delete button beside the entries the viewer may remove. Delete asks
 * inline; every press re-renders the same message.
 *
 * Bounded for Components V2: a page holds {@link REPLY_PANEL_PAGE_SIZE}
 * three-component sections plus the header, the type menu, the question
 * row and the page row (at most 37 components), and previews are clipped
 * so the text stays far below 4000 characters. Nothing in it pings.
 */
import { ButtonStyle, ContainerBuilder, escapeMarkdown, time, TimestampStyles } from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import {
  actionButton,
  buttonRow,
  divider,
  pageControls,
  sectionWithButton,
  textBlock,
  v2Edit,
} from '../../../../infra/discord/v2';
import type { ReplyFilter } from '../../../../persistence/repositories/reply.repo';
import { replyTypeOf, type ReplyDoc } from '../../../../persistence/schemas/reply.schema';
import { buildFilterMenu } from './panel-filter-menu';
import { encodePanelId, type EncodedFilter } from './panel-state';

export const REPLY_PANEL_PAGE_SIZE = 8;
const PREVIEW_LENGTH = 150;

/** What the last press did, shown above the entries. */
export type PanelNotice = 'deleted' | 'gone' | 'forbidden' | 'filter_gone';

export interface PanelModel {
  readonly filter: ReplyFilter;
  readonly encodedFilter: EncodedFilter;
  readonly page: number;
  readonly pageCount: number;
  readonly total: number;
  readonly items: readonly ReplyDoc[];
  /** Whether the viewer may delete an entry added by `createdBy`. */
  readonly canDelete: (createdBy: string | null | undefined) => boolean;
  /** The entry whose deletion awaits confirmation. */
  readonly confirming?: string;
  readonly notice?: PanelNotice;
}

const oneLine = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return escapeMarkdown(flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`);
};

const filterLabel = (t: BoundTranslate, filter: ReplyFilter): string => {
  if (filter.type === undefined) return t('replies:reply_panel.filter_all');
  if (filter.type === 'random') return t('replies:reply_panel.filter_random');
  return filter.input === undefined
    ? t('replies:reply_panel.filter_keyword')
    : t('replies:reply_panel.filter_one', { keyword: oneLine(filter.input, 100) });
};

const entryText = (t: BoundTranslate, doc: ReplyDoc): string => {
  const head =
    replyTypeOf(doc) === 'random'
      ? t('replies:reply_panel.entry_random')
      : t('replies:reply_panel.entry_keyword', { keyword: oneLine(doc.input ?? '', 100) });
  const by =
    typeof doc.created_by === 'string' && doc.created_by !== ''
      ? `<@${doc.created_by}>`
      : t('replies:reply_panel.unknown_creator');
  const at = time(doc._id.getTimestamp(), TimestampStyles.RelativeTime);
  return [
    `${head} → ${oneLine(doc.reply, PREVIEW_LENGTH)}`,
    `-# ${t('replies:reply_panel.entry_meta', { creator: by, created: at })}`,
  ].join('\n');
};

/** The panel as an edit body; `v2Edit` also converts the deferred reply. */
export const buildReplyPanel = (
  t: BoundTranslate,
  model: PanelModel,
): ReturnType<typeof v2Edit> => {
  const id = (op: 'p' | 'd' | 'y' | 'n', target: string, page = model.page): string =>
    encodePanelId({ filter: model.encodedFilter, page, op, target });
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        `### ${t('replies:reply_panel.title')}`,
        `-# ${t('replies:reply_panel.summary', {
          filter: filterLabel(t, model.filter),
          count: model.total,
          page: model.page + 1,
          pages: model.pageCount,
        })}`,
      ),
    )
    .addActionRowComponents(buildFilterMenu(t, model.filter, model.encodedFilter));
  if (model.notice !== undefined)
    container.addTextDisplayComponents(textBlock(t(`replies:reply_panel.notice_${model.notice}`)));
  if (model.items.length === 0)
    container.addTextDisplayComponents(textBlock(t('replies:reply_panel.empty')));
  for (const doc of model.items) {
    const entryId = doc._id.toString();
    const text = entryText(t, doc);
    if (!model.canDelete(doc.created_by)) {
      container.addTextDisplayComponents(textBlock(text));
      continue;
    }
    if (model.confirming === entryId) {
      container
        .addTextDisplayComponents(
          textBlock(text, `**${t('replies:reply_panel.confirm_question')}**`),
        )
        .addActionRowComponents(
          buttonRow(
            actionButton(id('y', entryId), t('replies:reply_panel.confirm'), ButtonStyle.Danger),
            actionButton(id('n', entryId), t('replies:reply_panel.cancel')),
          ),
        );
      continue;
    }
    container.addSectionComponents(
      sectionWithButton(text, actionButton(id('d', entryId), t('replies:reply_panel.delete'))),
    );
  }
  const controls = pageControls({
    page: model.page,
    pageCount: model.pageCount,
    customId: (target) => id('p', '-', target),
  });
  if (controls !== undefined)
    container.addSeparatorComponents(divider()).addActionRowComponents(controls);
  return v2Edit([container]);
};
