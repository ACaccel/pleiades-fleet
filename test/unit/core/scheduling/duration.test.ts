import { describe, expect, it } from 'vitest';

import {
  formatDurationMinutes,
  parseDuration,
  parseDurationMinutes,
  splitDurationMinutes,
} from '../../../../src/core/scheduling';

describe('parseDuration', () => {
  it.each([
    ['1s', 1000],
    ['45s', 45_000],
    ['2m', 120_000],
    ['1h', 3_600_000],
    ['3h', 10_800_000],
    ['1d', 86_400_000],
    ['7d', 604_800_000],
    ['1w', 604_800_000],
    ['2w', 1_209_600_000],
    ['0s', 0],
    ['1h30m', 5_400_000],
    ['1d12h', 129_600_000],
    ['30m1h', 5_400_000],
    ['1w2d3h4m5s', 788_645_000],
  ])('parses %s into %d ms', (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each([
    ['', 'empty string'],
    ['30', 'missing unit'],
    ['m', 'missing count'],
    ['30x', 'unknown unit'],
    ['-5m', 'negative count'],
    ['1.5h', 'fractional count'],
    ['1h1h', 'repeated unit'],
    ['1h 30m', 'inner whitespace'],
    ['1h30', 'trailing count without unit'],
    [' 5m', 'leading whitespace'],
    ['5m ', 'trailing whitespace'],
    ['5M', 'uppercase unit'],
  ])('returns null for %s (%s)', (input) => {
    expect(parseDuration(input)).toBeNull();
  });
});

describe('parseDurationMinutes', () => {
  it.each([
    ['1m', 1],
    ['90m', 90],
    ['1h30m', 90],
    ['120s', 2],
    ['1w', 10_080],
    [' 2H ', 120],
  ])('reads %s as %d minutes', (input, expected) => {
    expect(parseDurationMinutes(input)).toBe(expected);
  });

  it.each([['90s'], ['30'], ['1.5h'], ['soon'], ['']])('rejects %s', (input) => {
    expect(parseDurationMinutes(input)).toBeNull();
  });
});

describe('formatDurationMinutes', () => {
  it.each([
    [1, '1m'],
    [60, '1h'],
    [90, '1h30m'],
    [1440, '1d'],
    [1501, '1d1h1m'],
    [10_080, '7d'],
    [0, '0m'],
  ])('writes %d minutes as %s, which parses back', (minutes, text) => {
    expect(formatDurationMinutes(minutes)).toBe(text);
    expect(parseDurationMinutes(text)).toBe(minutes);
  });

  it('splits minutes into days, hours and minutes', () => {
    expect(splitDurationMinutes(1501)).toEqual({ days: 1, hours: 1, minutes: 1 });
  });
});
