/**
 * Components V2 messages for `/level detail`, shared by the command and the
 * `level_page` button so a page renders the same either way.
 */
import { ContainerBuilder, SectionBuilder, ThumbnailBuilder, escapeMarkdown } from 'discord.js';
import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { divider, pageControls, textBlock, v2Edit } from '../../../../infra/discord/v2';
import type { Mee6Player } from './leaderboard';
import { encodeLevelPageCustomId } from './detail-custom-id';
import { formatCardFields, formatLeaderboardPage, formatNumber } from './detail-format';

const footerLine = (t: BoundTranslate, total: number): string =>
  `-# ${t('replies:level_detail.footer', { total: formatNumber(total) })}`;

/** A section needs a usable image; an entry without one falls back to plain text. */
const isImageUrl = (value: string): boolean => /^https?:\/\//u.test(value);

/**
 * One leaderboard page: a section per rank with the member's avatar beside
 * it, and ◀ / ▶ buttons bound to `invokerId`. A page past the end clamps,
 * and the buttons name their target page, so no two IDs repeat.
 */
export const buildLeaderboardReply = (
  players: readonly Mee6Player[],
  requestedPage: number,
  invokerId: string,
  t: BoundTranslate,
  highlightRank?: number,
): ReturnType<typeof v2Edit> => {
  const { page, pages, entries } = formatLeaderboardPage(players, requestedPage, t, highlightRank);
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(`## ${t('replies:level_detail.page_title', { page, pages })}`),
    )
    .addSeparatorComponents(divider());
  for (const entry of entries)
    if (isImageUrl(entry.avatarUrl))
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(textBlock(entry.text))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(entry.avatarUrl)),
      );
    else container.addTextDisplayComponents(textBlock(entry.text));
  container
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(footerLine(t, players.length)));
  const controls = pageControls({
    page: page - 1,
    pageCount: pages,
    customId: (target) => encodeLevelPageCustomId({ invokerId, page: target + 1 }),
  });
  if (controls) container.addActionRowComponents(controls);
  return v2Edit([container]);
};

/** A ranked member's personal card; `index` is their position in `players`. */
export const buildMemberCard = (
  players: readonly Mee6Player[],
  index: number,
  t: BoundTranslate,
  member: { readonly name: string; readonly avatarUrl: string },
): ReturnType<typeof v2Edit> => {
  const lines = formatCardFields(players, index, t).map((field) =>
    field.inline ? `**${field.name}**: ${field.value}` : `**${field.name}**\n${field.value}`,
  );
  const [headline = '', ...rest] = lines;
  const title = `## ${t('replies:level_detail.card_title', { name: escapeMarkdown(member.name) })}`;
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(textBlock(title, headline))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(member.avatarUrl)),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(...rest), textBlock(footerLine(t, players.length)));
  return v2Edit([container]);
};
