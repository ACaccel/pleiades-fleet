import { describe, expect, it } from 'vitest';

import {
  formatDurationSeconds,
  parseDuration,
  parseDurationSeconds,
  splitDurationSeconds,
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

describe('parseDurationSeconds', () => {
  it.each([
    ['1s', 1],
    ['90s', 90],
    ['1m30s', 90],
    ['1h30m', 5400],
    ['1w', 604_800],
    [' 2H ', 7200],
  ])('reads %s as %d seconds', (input, expected) => {
    expect(parseDurationSeconds(input)).toBe(expected);
  });

  it.each([['30'], ['1.5h'], ['soon'], ['']])('rejects %s', (input) => {
    expect(parseDurationSeconds(input)).toBeNull();
  });
});

describe('formatDurationSeconds', () => {
  it.each([
    [1, '1s'],
    [90, '1m30s'],
    [3600, '1h'],
    [5400, '1h30m'],
    [86_400, '1d'],
    [90_061, '1d1h1m1s'],
    [604_800, '7d'],
    [0, '0s'],
  ])('writes %d seconds as %s, which parses back', (seconds, text) => {
    expect(formatDurationSeconds(seconds)).toBe(text);
    expect(parseDurationSeconds(text)).toBe(seconds);
  });

  it('splits seconds into days, hours, minutes and seconds', () => {
    expect(splitDurationSeconds(90_061)).toEqual({ days: 1, hours: 1, minutes: 1, seconds: 1 });
  });
});
