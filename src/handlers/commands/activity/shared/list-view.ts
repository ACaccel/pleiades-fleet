import { ContainerBuilder, time, TimestampStyles, type Guild } from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import { encodeId } from '../../../../infra/discord/custom-id';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  joinWithinLimit,
  noticeContainer,
  pageControls,
  pageWindow,
  textBlock,
  type V2TopLevelComponent,
} from '../../../../infra/discord/v2';
import type { ActivityDoc } from '../../../../persistence/schemas/activity.schema';
import { visibleActivities } from './visible';

const K = 'replies:activity';

/** Activities per page; ten lines stay far inside the text budget. */
export const ACTIVITY_LIST_PAGE_SIZE = 10;

/** Custom ID of a page button; `buttons/activity` routes `page` to {@link renderActivityList}. */
const pageId = (target: number): string => encodeId('activity', 'page', target);

/**
 * `/activity list`: open activities in channels `userId` can see, soonest
 * deadline first, one page at a time. Page buttons re-render the same
 * ephemeral message, re-reading visibility for whoever pressed them.
 */
export const renderActivityList = (
  guild: Guild,
  userId: string,
  docs: readonly ActivityDoc[],
  page: number,
  t: BoundTranslate,
): V2TopLevelComponent[] => {
  const open = visibleActivities(guild, userId, docs)
    .filter((doc) => (doc.status ?? 'open') === 'open')
    .sort((a, b) => a.expired_at - b.expired_at);
  if (open.length === 0) return [noticeContainer('info', t(`${K}.list_empty`))];

  const window = pageWindow(open, page, ACTIVITY_LIST_PAGE_SIZE);
  const heading = `### ${t(`${K}.list_header`, { count: open.length })}`;
  const lines = window.items.map((doc) =>
    t(`${K}.list_line`, {
      title: doc.title,
      link: `https://discord.com/channels/${guild.id}/${doc.channel_id}/${doc.message_id}`,
      count: doc.participants.length,
      deadline: time(Math.floor(doc.expired_at / 1000), TimestampStyles.RelativeTime),
    }),
  );
  const body = joinWithinLimit(lines, {
    maxLength: V2_MAX_TEXT_LENGTH - heading.length - 1,
    more: (count) => t(`${K}.and_more_activities`, { count }),
  });
  const card = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(heading, body));
  const controls = pageControls({
    page: window.page,
    pageCount: window.pageCount,
    customId: pageId,
  });
  if (controls) card.addActionRowComponents(controls);
  return [card];
};
