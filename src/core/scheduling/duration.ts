/**
 * Duration-string parsing for scheduled features.
 *
 * Shared by the giveaway and activity plugins, which both accept a
 * human-typed duration (e.g. `30m`, `2h`, `1d`, `1h30m`) and need it as a
 * millisecond offset for `JobManager` scheduling. A pure,
 * dependency-free helper.
 */

/** A supported single-character duration unit. */
type DurationUnit = 's' | 'm' | 'h' | 'd' | 'w';

/** Millisecond factor for each {@link DurationUnit}. */
const UNIT_TO_MS: Readonly<Record<DurationUnit, number>> = Object.freeze({
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
});

const DURATION_PATTERN = /^(?:\d+[smhdw])+$/;
const SEGMENT_PATTERN = /(\d+)([smhdw])/g;

/**
 * Parse a duration string of one or more `<count><unit>` segments into
 * milliseconds. Segments add up and each unit may appear once, in any order.
 *
 * @param duration - e.g. `"45s"`, `"30m"`, `"2h"`, `"7d"`, `"1w"`, `"1h30m"`.
 * @returns the duration in milliseconds, or `null` when the input does
 *          not match the grammar or repeats a unit.
 */
export const parseDuration = (duration: string): number | null => {
  if (!DURATION_PATTERN.test(duration)) return null;
  const seen = new Set<string>();
  let total = 0;
  for (const [, count, unit] of duration.matchAll(SEGMENT_PATTERN)) {
    // The segment pattern guarantees both groups; the guard narrows the
    // `string | undefined` that `noUncheckedIndexedAccess` infers.
    if (count === undefined || unit === undefined || seen.has(unit)) return null;
    seen.add(unit);
    total += Number.parseInt(count, 10) * UNIT_TO_MS[unit as DurationUnit];
  }
  return total;
};

const SECOND_MS = UNIT_TO_MS.s;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE;
const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR;

/**
 * Parse a human-typed duration into seconds, ignoring surrounding
 * whitespace and letter case.
 *
 * @returns the seconds, or `null` when {@link parseDuration} rejects the text.
 */
export const parseDurationSeconds = (duration: string): number | null => {
  const ms = parseDuration(duration.trim().toLowerCase());
  return ms === null ? null : ms / SECOND_MS;
};

/** A whole-second duration split into days, hours, minutes and seconds. */
interface DurationParts {
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
  readonly seconds: number;
}

/** Split `totalSeconds` into the largest whole days, then hours, minutes and seconds. */
export const splitDurationSeconds = (totalSeconds: number): DurationParts => ({
  days: Math.floor(totalSeconds / SECONDS_PER_DAY),
  hours: Math.floor((totalSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR),
  minutes: Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE),
  seconds: totalSeconds % SECONDS_PER_MINUTE,
});

/**
 * Write `totalSeconds` in the grammar {@link parseDurationSeconds} reads,
 * e.g. `5400` as `1h30m`; zero is `0s`.
 */
export const formatDurationSeconds = (totalSeconds: number): string => {
  const { days, hours, minutes, seconds } = splitDurationSeconds(totalSeconds);
  const text = [
    [days, 'd'],
    [hours, 'h'],
    [minutes, 'm'],
    [seconds, 's'],
  ]
    .filter(([count]) => count !== 0)
    .map(([count, unit]) => `${String(count)}${String(unit)}`)
    .join('');
  return text === '' ? '0s' : text;
};
