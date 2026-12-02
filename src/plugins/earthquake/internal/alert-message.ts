/**
 * Renders an early-warning alert as the notification rule's pair: a
 * plain-text line (the only part that pings, and the text a mobile push
 * shows) and a Components V2 card with the details. Edits for a later alert
 * of the same quake reuse the same renderers with the `updated` footer.
 */
import { ContainerBuilder, roleMention } from 'discord.js';

import type { Translator } from '../../../core/i18n';
import { textBlock } from '../../../infra/discord/v2';
import { EARTHQUAKE_REPORT_COLORS } from '../../../infra/discord/presentation-colors';
import { intensityAtLeast, type EarthquakeAlert, type Intensity } from './alert-request';

/** Translation key suffix per intensity; `-`/`+` are the CWA's lower and upper halves. */
const INTENSITY_KEYS: Readonly<Record<Intensity, string>> = {
  '0': '0',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5-': '5_lower',
  '5+': '5_upper',
  '6-': '6_lower',
  '6+': '6_upper',
  '7': '7',
};

type T = Pick<Translator, 't'>;

/** The localized label of a CWA intensity, such as `5弱` or `5 Weak`. */
export const intensityLabel = (intensity: Intensity, translator: T): string =>
  translator.t(`replies:earthquake.alert.intensity.${INTENSITY_KEYS[intensity]}`);

/**
 * Whether an alert's local intensity reaches the operator's ping threshold
 * (`earthquake_alert.ping_min_local_intensity`).
 */
export const isPingWorthy = (alert: EarthquakeAlert, threshold: Intensity): boolean =>
  intensityAtLeast(alert.localIntensity, threshold);

/** Two decimals with a hemisphere letter, such as `23.85°N, 120.82°E`. */
export const formatCoordinates = (lat: number, lon: number): string =>
  `${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(2)}°${lon < 0 ? 'W' : 'E'}`;

const mapUrl = (lat: number, lon: number): string =>
  `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(4)},${lon.toFixed(4)}`;

/** One decimal at most, so `10` stays `10` and `10.25` reads `10.3`. */
const oneDecimal = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * The plain-text line: intensity, arrival and epicenter, prefixed by the role
 * mention when pinging. The arrival is counted in seconds from `nowMs`
 * rather than written as timestamp markup, which a push notification may not
 * render; the card keeps the live countdown.
 */
export const renderAlertLine = (
  alert: EarthquakeAlert,
  translator: T,
  mentionRoleId: string | undefined,
  nowMs: number,
): string => {
  const seconds = Math.ceil(alert.arrivalTime - nowMs / 1000);
  const headline = translator.t('replies:earthquake.alert.headline', {
    intensity: intensityLabel(alert.localIntensity, translator),
    arrival:
      seconds > 0
        ? translator.t('replies:earthquake.alert.arrival_in', { seconds })
        : translator.t('replies:earthquake.alert.arrived'),
    epicenter: formatCoordinates(alert.epicenterLat, alert.epicenterLon),
  });
  return mentionRoleId === undefined ? headline : `${roleMention(mentionRoleId)} ${headline}`;
};

/** The follow-up line that pings the role once an update first reaches the threshold. */
export const renderUpgradeContent = (
  alert: EarthquakeAlert,
  translator: T,
  roleId: string,
): string =>
  `${roleMention(roleId)} ${translator.t('replies:earthquake.alert.upgraded', {
    intensity: intensityLabel(alert.localIntensity, translator),
  })}`;

/**
 * The card under the line: one labelled value per row, red at or above the
 * ping threshold and amber below. It never pings; the sender sets
 * `allowedMentions: { parse: [] }`.
 */
export const renderAlertCard = (
  alert: EarthquakeAlert,
  translator: T,
  options: {
    readonly pingThreshold: Intensity;
    readonly updated: boolean;
    readonly timestamp: Date;
  },
): ContainerBuilder => {
  const { epicenterLat: lat, epicenterLon: lon, arrivalTime } = alert;
  const label = (key: string): string => `**${translator.t(`replies:earthquake.alert.${key}`)}**`;
  const footer = translator.t(
    options.updated ? 'replies:earthquake.alert.footer_updated' : 'replies:earthquake.alert.footer',
  );
  return new ContainerBuilder()
    .setAccentColor(
      isPingWorthy(alert, options.pingThreshold)
        ? EARTHQUAKE_REPORT_COLORS.red
        : EARTHQUAKE_REPORT_COLORS.orange,
    )
    .addTextDisplayComponents(
      textBlock(
        `## ${translator.t('replies:earthquake.alert.title')}`,
        `${label('magnitude')} M${alert.magnitude.toFixed(1)}`,
        `${label('depth')} ${translator.t('replies:earthquake.alert.depth_value', {
          depth: oneDecimal(alert.depthKm),
        })}`,
        `${label('max_intensity')} ${intensityLabel(alert.maxIntensity, translator)}`,
        `${label('local_intensity')} ${intensityLabel(alert.localIntensity, translator)}`,
        `${label('arrival')} <t:${arrivalTime}:R> (<t:${arrivalTime}:T>)`,
        `${label('epicenter')} [${formatCoordinates(lat, lon)}](${mapUrl(lat, lon)})`,
      ),
      textBlock(`-# ${footer} · <t:${Math.floor(options.timestamp.getTime() / 1000)}:T>`),
    );
};
