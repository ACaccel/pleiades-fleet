/**
 * Renders a CWA significant earthquake report as a Components V2 card.
 *
 * Labels come from the translator; the report's own text (content,
 * epicenter, county names, intensity labels) is upstream data and is
 * shown as published. Every variable-length part is capped, and the county
 * list takes whatever remains of the 4000-character message budget, ending
 * in an "N more" line when it does not fit.
 */
import { ContainerBuilder, MediaGalleryBuilder } from 'discord.js';

import type { Translator } from '../../../core/i18n';
import { divider, joinWithinLimit, textBlock, V2_MAX_TEXT_LENGTH } from '../../../infra/discord/v2';
import { EARTHQUAKE_REPORT_COLORS, EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import type { CwaReport } from './cwa-report';

/** Caps for the upstream free text; the county list gets at least the rest. */
const CONTENT_MAX = 2048;
const EPICENTER_MAX = 1024;

/** `ReportColor` values the CWA publishes, mapped to card accents. */
const REPORT_COLOR_BY_NAME: Readonly<Record<string, number>> = {
  // i18n-ignore: CWA API enum value (green), matched against upstream data
  綠色: EARTHQUAKE_REPORT_COLORS.green,
  // i18n-ignore: CWA API enum value (yellow), matched against upstream data
  黃色: EARTHQUAKE_REPORT_COLORS.yellow,
  // i18n-ignore: CWA API enum value (orange), matched against upstream data
  橙色: EARTHQUAKE_REPORT_COLORS.orange,
  // i18n-ignore: CWA API enum value (red), matched against upstream data
  紅色: EARTHQUAKE_REPORT_COLORS.red,
};

/**
 * Separators the CWA uses when one summary row lists several counties.
 */
// i18n-ignore: CJK list separators found in upstream county data
const COUNTY_SEPARATOR = /[、,，]/;

/** Suffix marking the upper half of a split intensity level (`5強`). */
// i18n-ignore: CWA intensity suffix, matched against upstream data
const UPPER_LEVEL_SUFFIX = '強';

/**
 * Sort key for a CWA intensity label. Levels 5 and 6 are split into a
 * lower (`弱`) and upper (`強`) half, so each level takes two slots;
 * an unrecognised label sorts last.
 */
export const intensityRank = (label: string): number => {
  const level = /^(\d)/.exec(label.trim());
  if (level === null) return -1;
  return Number(level[1]) * 2 + (label.includes(UPPER_LEVEL_SUFFIX) ? 1 : 0);
};

/** One county's strongest intensity across every row of the report. */
interface CountyIntensity {
  readonly county: string;
  readonly intensity: string;
}

/**
 * Fold the report's shaking areas into one entry per county with its
 * strongest intensity, strongest first. The feed mixes per-county rows
 * with summary rows that join several counties, so both are split and
 * merged rather than trusting either kind to be complete.
 */
export const summariseCountyIntensities = (
  areas: CwaReport['areas'],
): readonly CountyIntensity[] => {
  const strongest = new Map<string, string>();
  for (const area of areas) {
    for (const raw of area.county.split(COUNTY_SEPARATOR)) {
      const county = raw.trim();
      if (county.length === 0) continue;
      const current = strongest.get(county);
      if (current === undefined || intensityRank(area.intensity) > intensityRank(current)) {
        strongest.set(county, area.intensity);
      }
    }
  }
  // Stable sort keeps the upstream order among counties at the same level.
  return [...strongest]
    .map(([county, intensity]) => ({ county, intensity }))
    .sort((a, b) => intensityRank(b.intensity) - intensityRank(a.intensity));
};

const truncate = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** Build the card for one report in the bot's configured language. */
export const buildReportCard = (report: CwaReport, translator: Translator): ContainerBuilder => {
  const unixSeconds = Math.floor(report.originTimeMs / 1000);
  const label = (key: string): string => `**${translator.t(`replies:earthquake.report.${key}`)}**`;
  const title = translator.t('replies:earthquake.report.title', { number: report.number });
  const head = [
    `## ${report.webUrl === undefined ? title : `[${title}](${report.webUrl})`}`,
    truncate(report.content, CONTENT_MAX),
    '',
    `${label('origin_time')} <t:${unixSeconds}:F>`,
    `${label('magnitude')} ${report.magnitude.toFixed(1)}`,
    `${label('depth')} ${translator.t('replies:earthquake.report.depth_value', { depth: report.depthKm })}`,
    // The feed pads distances with runs of spaces.
    `${label('epicenter')} ${truncate(report.epicenter.replace(/\s+/g, ' ').trim(), EPICENTER_MAX)}`,
  ].join('\n');
  const footer = `-# ${translator.t('replies:earthquake.report.footer')}`;
  const card = new ContainerBuilder()
    .setAccentColor(
      (report.color === undefined ? undefined : REPORT_COLOR_BY_NAME[report.color]) ??
        EMBED_COLORS.info,
    )
    .addTextDisplayComponents(textBlock(head));

  const counties = summariseCountyIntensities(report.areas);
  if (counties.length > 0) {
    const heading = label('intensity');
    const list = joinWithinLimit(
      counties.map((entry) => `${entry.county} ${entry.intensity}`),
      {
        // One newline joins the heading to the list.
        maxLength: V2_MAX_TEXT_LENGTH - head.length - footer.length - heading.length - 1,
        more: (count) => translator.t('replies:earthquake.report.intensity_more', { count }),
      },
    );
    card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(heading, list));
  }
  const { imageUrl } = report;
  if (imageUrl !== undefined) {
    card.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems((item) => item.setURL(imageUrl)),
    );
  }
  return card.addTextDisplayComponents(textBlock(footer));
};
