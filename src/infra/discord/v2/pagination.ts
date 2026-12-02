/**
 * Pagination that edits the same message in place.
 *
 * The caller encodes the target page in each button's custom ID and, on a
 * press, re-renders the page with `update`. Pages are clamped, so a stale
 * button from a shrunken list lands on the last page instead of failing.
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';

interface PageWindow<T> {
  readonly items: readonly T[];
  /** Zero-based page actually shown after clamping. */
  readonly page: number;
  readonly pageCount: number;
}

/** The slice of `items` on `page`, clamped into range; an empty list has one empty page. */
export const pageWindow = <T>(
  items: readonly T[],
  page: number,
  perPage: number,
): PageWindow<T> => {
  const size = Math.max(1, Math.floor(perPage));
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const current = Number.isInteger(page) ? Math.min(Math.max(page, 0), pageCount - 1) : 0;
  return { items: items.slice(current * size, (current + 1) * size), page: current, pageCount };
};

interface PageControlsOptions {
  readonly page: number;
  readonly pageCount: number;
  /**
   * Custom ID that re-renders page `target`. The disabled counter uses
   * `customId(-1)`, so every button of the row has a distinct ID.
   */
  readonly customId: (target: number) => string;
  readonly previousLabel?: string;
  readonly nextLabel?: string;
}

/**
 * Previous / counter / next buttons, or `undefined` for a single page so
 * the caller can omit the row. Disabled edge buttons keep in-range
 * targets and the counter uses `-1`, because Discord requires unique
 * custom IDs per message.
 */
export const pageControls = ({
  page,
  pageCount,
  customId,
  previousLabel = '◀',
  nextLabel = '▶',
}: PageControlsOptions): ActionRowBuilder<ButtonBuilder> | undefined => {
  if (pageCount <= 1) return undefined;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(customId(Math.max(page - 1, 0)))
      .setLabel(previousLabel)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 0),
    new ButtonBuilder()
      .setCustomId(customId(-1))
      .setLabel(`${page + 1} / ${pageCount}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(customId(Math.min(page + 1, pageCount - 1)))
      .setLabel(nextLabel)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= pageCount - 1),
  );
};
