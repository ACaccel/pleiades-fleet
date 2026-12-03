/**
 * The `/db list` panel: one container with the query and sort in its header,
 * a section per document with **Details** beside it, and paging in place.
 */
import { ButtonStyle, ContainerBuilder, escapeMarkdown } from 'discord.js';

import { idString } from '../../../../application/db-inspect/display';
import { PAGE_SIZE, type QueryPage } from '../../../../application/db-inspect/service';
import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  actionButton,
  divider,
  pageControls,
  sectionWithButton,
  textBlock,
} from '../../../../infra/discord/v2';

import { encodeDbPageCustomId, encodeDbViewCustomId } from './custom-id';
import { SUMMARY_PART_LIMIT, dbReply, formatCount, truncate, type DbReply } from './text';
import { conditionValue, fieldMap, operatorLabel, sortLabel, summaryOf } from './values';

const header = (page: QueryPage, guild: string, t: BoundTranslate): string => {
  const total = page.total.capped
    ? t('replies:db_inspect.list.total_capped', { count: formatCount(page.total.count) })
    : formatCount(page.total.count);
  return [
    `## ${t('replies:db_inspect.list.title', { collection: page.collection })}`,
    t('replies:db_inspect.guild', { guild: escapeMarkdown(guild) }),
    ...(page.condition === undefined
      ? []
      : [
          t('replies:db_inspect.list.filter', {
            field: page.condition.field,
            operator: operatorLabel(page.condition, t),
            value: escapeMarkdown(truncate(conditionValue(page.condition), SUMMARY_PART_LIMIT)),
          }),
        ]),
    t('replies:db_inspect.list.sort', { sort: sortLabel(page.sort, t) }),
    ...(page.unindexedFilter ? [`-# ${t('replies:db_inspect.list.unindexed')}`] : []),
    `-# ${t('replies:db_inspect.list.page_info', {
      page: page.page + 1,
      pages: page.pageCount,
      total,
    })}`,
  ].join('\n');
};

/**
 * Rows share what the header leaves of the V2 text limit, so ten long summaries
 * shorten instead of failing the reply.
 */
const rowLimit = (headerLength: number, rows: number): number =>
  Math.floor((V2_MAX_TEXT_LENGTH - headerLength - 100) / Math.max(1, rows));

export const buildListReply = (page: QueryPage, guild: string, t: BoundTranslate): DbReply => {
  const fields = fieldMap(page.fields);
  const offset = page.page * PAGE_SIZE;
  const top = header(page, guild, t);
  const limit = rowLimit(top.length, page.documents.length);
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(top))
    .addSeparatorComponents(divider());
  if (page.documents.length === 0)
    container.addTextDisplayComponents(textBlock(t('replies:db_inspect.list.empty')));
  // Ten rows of three components each stay within the 40-component limit.
  page.documents.forEach((document, index) => {
    const summary = summaryOf(document, page.summaryFields, fields, page.names);
    const row = `\`${offset + index + 1}.\` \`${truncate(idString(document), 40)}\` ${summary}`;
    container.addSectionComponents(
      sectionWithButton(
        truncate(row.trimEnd(), limit),
        actionButton(
          encodeDbViewCustomId(page.token, index),
          t('replies:db_inspect.list.detail'),
          ButtonStyle.Secondary,
        ),
      ),
    );
  });
  const controls = pageControls({
    page: page.page,
    pageCount: page.pageCount,
    customId: (target) => encodeDbPageCustomId(page.token, target),
  });
  if (controls !== undefined) container.addActionRowComponents(controls);
  return dbReply(container);
};
