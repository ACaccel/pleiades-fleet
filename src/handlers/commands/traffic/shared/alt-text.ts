/**
 * Short text descriptions of the `/traffic` images, set on each media
 * gallery item so screen readers and clients that do not load images can
 * still read the gist: the headline count with its peak, and the top
 * entries of each ranking. Built from the same translated view models the
 * renderers draw, clipped to Discord's 1024-character limit.
 */
import { formatCount } from './dashboard';
import type { AnyRankRow, HeroTile, RankingColumn, TrendSection } from './dashboard/types-common';
import type { TFn } from './types';

/** Discord's limit on a media gallery item description. */
const ALT_TEXT_LIMIT = 1024;
/** Entries named per ranking; the image shows the rest. */
const TOP_ENTRIES = 3;

const K = 'replies:traffic.alt';

export const clipAlt = (text: string): string =>
  text.length <= ALT_TEXT_LIMIT ? text : `${text.slice(0, ALT_TEXT_LIMIT - 1)}…`;

/** A ranking reduced to names and counts. */
export interface AltRanking {
  readonly title: string;
  readonly rows: readonly { readonly name: string; readonly value: number }[];
}

const rowValue = (row: AnyRankRow): number =>
  row.value ?? row.segments.reduce((total, part) => total + part, 0);

/** The rows of a rendered ranking column, for {@link rankingAlt}. */
export const altRankingOf = (column: RankingColumn<AnyRankRow>): AltRanking => ({
  title: column.title,
  rows: column.rows.map((row) => ({ name: row.name, value: rowValue(row) })),
});

/** "Messages, Last 30 days: 12,345 total, peak 11/20 (812)". */
export const summaryAlt = (
  t: TFn,
  range: string,
  hero: Pick<HeroTile, 'label' | 'value'>,
  trend: Pick<TrendSection, 'current' | 'xLabels'>,
): string => {
  const params = { metric: hero.label, range, total: hero.value };
  const peak = Math.max(0, ...trend.current);
  const at = trend.current.indexOf(peak);
  const label = trend.xLabels[at];
  if (peak === 0 || label === undefined) return t(`${K}.headline_flat`, params);
  return t(`${K}.headline`, { ...params, peak: label, peakCount: formatCount(peak) });
};

/** "Members · top 5: Ann (120), Bo (98), Cy (40). Channels · top 5: …". */
export const rankingAlt = (t: TFn, rankings: readonly AltRanking[]): string =>
  rankings
    .map(({ title, rows }) =>
      t(`${K}.ranking`, {
        title,
        entries:
          rows.length === 0
            ? t(`${K}.none`)
            : rows
                .slice(0, TOP_ENTRIES)
                .map((row) => `${row.name} (${formatCount(row.value)})`)
                .join(', '),
      }),
    )
    .join(' ');
