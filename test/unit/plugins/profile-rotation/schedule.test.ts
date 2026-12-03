import { describe, expect, it } from 'vitest';

import type { GuildSettings } from '../../../../src/core/guild-settings';
import {
  localDate,
  pickProfile,
  planRotation,
  retryDelay,
  rotationDelay,
  withinDates,
  type RotationState,
} from '../../../../src/plugins/profile-rotation/internal/schedule';

const IMAGE = `${'a'.repeat(64)}.png`;
const PROFILES = [
  { name: 'Spring', iconFile: IMAGE },
  { name: 'Summer', iconFile: IMAGE },
];
const rotation = (patch: Partial<GuildSettings['profileRotation']> = {}) => ({
  enabled: true,
  minIntervalMinutes: 10,
  maxIntervalMinutes: 60,
  startDate: null,
  endDate: null,
  profiles: PROFILES,
  ...patch,
});
const STATE: RotationState = {
  originalName: 'Home',
  originalIcon: true,
  nextAt: 1_000,
  lastProfile: 'Spring',
  failures: 0,
};
const plan = (
  patch: Partial<GuildSettings['profileRotation']>,
  state: RotationState | undefined,
  now = 2_000,
  today = '2026-04-01',
) => planRotation({ rotation: rotation(patch), state, now, today, random: () => 0 });

describe('rotation timing', () => {
  it("dates a moment in the server's time zone", () => {
    const instant = Date.UTC(2026, 2, 31, 17, 0);
    expect(localDate(instant, 'UTC')).toBe('2026-03-31');
    expect(localDate(instant, 'Asia/Taipei')).toBe('2026-04-01');
  });
  it('treats the date range as inclusive and each bound as optional', () => {
    expect(withinDates('2026-04-01', '2026-04-01', '2026-04-01')).toBe(true);
    expect(withinDates('2026-04-02', null, '2026-04-01')).toBe(false);
    expect(withinDates('2026-03-31', '2026-04-01', null)).toBe(false);
    expect(withinDates('2026-03-31', null, null)).toBe(true);
  });
  it('waits a random time within the interval', () => {
    expect(rotationDelay(rotation(), () => 0)).toBe(10 * 60_000);
    expect(rotationDelay(rotation(), () => 0.5)).toBe(35 * 60_000);
    expect(rotationDelay(rotation(), () => 0.999999)).toBeLessThanOrEqual(60 * 60_000);
  });
  it('doubles the wait after each failure up to six hours', () => {
    expect(retryDelay(1)).toBe(10 * 60_000);
    expect(retryDelay(2)).toBe(20 * 60_000);
    expect(retryDelay(20)).toBe(6 * 60 * 60_000);
  });
  it('never shows the same profile twice in a row while there is another', () => {
    for (const random of [0, 0.5, 0.99])
      expect(pickProfile(PROFILES, 'Spring', () => random)?.name).toBe('Summer');
    expect(pickProfile(PROFILES.slice(0, 1), 'Spring', () => 0)?.name).toBe('Spring');
    expect(pickProfile([], null, () => 0)).toBeUndefined();
  });
});

describe('planRotation', () => {
  it('starts an enabled rotation and rotates once it is due', () => {
    expect(plan({}, undefined)).toEqual({ kind: 'start' });
    expect(plan({}, STATE, 500)).toEqual({ kind: 'wait' });
    expect(plan({}, STATE)).toEqual({ kind: 'rotate', profile: PROFILES[1] });
  });
  it('restores at once when turned off, out of range or without profiles', () => {
    for (const patch of [{ enabled: false }, { endDate: '2026-03-31' }, { profiles: [] }])
      expect(plan(patch, { ...STATE, nextAt: 99_999 })).toEqual({ kind: 'restore' });
    expect(plan({ enabled: false }, undefined)).toEqual({ kind: 'idle' });
    expect(plan({ startDate: '2026-04-02' }, undefined)).toEqual({ kind: 'idle' });
  });
  it('waits out the retry delay after a failed restore', () => {
    const failed = { ...STATE, failures: 1, nextAt: 5_000 };
    expect(plan({ enabled: false }, failed)).toEqual({ kind: 'wait' });
    expect(plan({ enabled: false }, failed, 5_000)).toEqual({ kind: 'restore' });
  });
});
