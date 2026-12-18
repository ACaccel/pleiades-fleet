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
