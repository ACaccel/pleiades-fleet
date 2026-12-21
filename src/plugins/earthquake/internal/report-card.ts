/**
 * Renders a CWA significant earthquake report as a Components V2 card.
 *
 * Labels come from the translator; the report's own text (content,
 * epicenter, county names, intensity labels) is upstream data and is
 * shown as published. Every variable-length part is capped, and the
 * intensity list takes whatever remains of the 4000-character message
 * budget, ending in an "N more" line when it does not fit.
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

/**
 * One line per intensity level, strongest first, naming every county at it:
 * a felt report lists most of the country, which reads better grouped than
 * as one county per line.
 */
const intensityLines = (
  counties: readonly CountyIntensity[],
  separator: string,
): readonly { readonly text: string; readonly counties: number }[] => {
  const byLevel = new Map<string, string[]>();
  for (const { county, intensity } of counties) {
    const level = byLevel.get(intensity);
    if (level === undefined) byLevel.set(intensity, [county]);
    else level.push(county);
  }
  return [...byLevel].map(([intensity, names]) => ({
    text: `**${intensity}** ${names.join(separator)}`,
    counties: names.length,
  }));
};

/**
 * Build the card for one report in the bot's configured language.
 *
 * `imageName` is the file uploaded with the message (see `report-image.ts`);
 * without it the card has no picture, because Discord cannot load the CWA's
 * image URL itself.
 */
export const buildReportCard = (
  report: CwaReport,
  translator: Translator,
  imageName?: string,
): ContainerBuilder => {
  const unixSeconds = Math.floor(report.originTimeMs / 1000);
  const t = (key: string, values?: Readonly<Record<string, string | number>>): string =>
    translator.t(`replies:earthquake.report.${key}`, values);
  const label = (key: string): string => `**${t(key)}**`;
  const title = t('title', { number: report.number });
  const head = [
    `## ${report.webUrl === undefined ? title : `[${title}](${report.webUrl})`}`,
    truncate(report.content, CONTENT_MAX),
  ].join('\n');
  const facts = [
    `### ${t('magnitude')} ${report.magnitude.toFixed(1)} · ${t('depth')} ${t('depth_value', { depth: report.depthKm })}`,
    `${label('origin_time')} <t:${unixSeconds}:F> (<t:${unixSeconds}:R>)`,
    // The feed pads distances with runs of spaces.
    `${label('epicenter')} ${truncate(report.epicenter.replace(/\s+/g, ' ').trim(), EPICENTER_MAX)}`,
  ].join('\n');
  const footer = `-# ${t('footer')}`;
  const card = new ContainerBuilder()
    .setAccentColor(
      (report.color === undefined ? undefined : REPORT_COLOR_BY_NAME[report.color]) ??
        EMBED_COLORS.info,
    )
    .addTextDisplayComponents(textBlock(head))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(facts));

  const lines = intensityLines(summariseCountyIntensities(report.areas), t('intensity_separator'));
  if (lines.length > 0) {
    const heading = label('intensity');
    const list = joinWithinLimit(
      lines.map((line) => line.text),
      {
        // One newline joins the heading to the list.
        maxLength:
          V2_MAX_TEXT_LENGTH - head.length - facts.length - footer.length - heading.length - 1,
        // Whole levels are dropped from the weak end; count their counties.
        more: (hidden) =>
          t('intensity_more', {
            count: lines.slice(-hidden).reduce((sum, line) => sum + line.counties, 0),
          }),
      },
    );
    card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(heading, list));
  }
  if (imageName !== undefined) {
    card.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems((item) =>
        item.setURL(`attachment://${imageName}`).setDescription(title),
      ),
    );
  }
  return card.addTextDisplayComponents(textBlock(footer));
};
