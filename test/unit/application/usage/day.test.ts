import { describe, expect, it } from 'vitest';

import { UsageDayCache, usageDayEndMs, usageDayOf } from '../../../../src/application/usage';

const TAIPEI = 'Asia/Taipei';
/** 2026-12-06T16:00:00Z is midnight starting 2026-12-07 in Taipei (UTC+8). */
const TAIPEI_MIDNIGHT = Date.UTC(2026, 11, 6, 16, 0, 0);

describe('usage days', () => {
  it('splits days at local midnight of the usage zone', () => {
    expect(usageDayOf(TAIPEI_MIDNIGHT - 1, TAIPEI)).toBe('2026-12-06');
    expect(usageDayOf(TAIPEI_MIDNIGHT, TAIPEI)).toBe('2026-12-07');
    expect(usageDayOf(TAIPEI_MIDNIGHT, 'UTC')).toBe('2026-12-06');
  });

  it('ends a day at the next local midnight, across month ends', () => {
    expect(usageDayEndMs('2026-12-06', TAIPEI)).toBe(TAIPEI_MIDNIGHT);
    expect(usageDayEndMs('2026-12-31', TAIPEI)).toBe(Date.UTC(2026, 11, 31, 16, 0, 0));
  });

  it('rejects a malformed day', () => {
    expect(() => usageDayEndMs('2026-12-6', TAIPEI)).toThrow(TypeError);
  });

  it('caches the current day until it ends', () => {
    const cache = new UsageDayCache(TAIPEI);
    expect(cache.dayOf(TAIPEI_MIDNIGHT - 60_000)).toBe('2026-12-06');
    expect(cache.dayOf(TAIPEI_MIDNIGHT - 1)).toBe('2026-12-06');
    expect(cache.dayOf(TAIPEI_MIDNIGHT)).toBe('2026-12-07');
    // A clock stepping back across midnight is recomputed, not served from cache.
    expect(cache.dayOf(TAIPEI_MIDNIGHT - 1)).toBe('2026-12-06');
  });
});
