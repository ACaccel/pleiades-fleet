/** Digest periods and local clock math in the digest time zone. */
import { describe, expect, it } from 'vitest';

import {
  digestPeriod,
  minutesOfDay,
  shiftDay,
  weekdayOf,
} from '../../../../src/application/ops-digest/period';

describe('digest periods', () => {
  it('covers yesterday, compared with the day before', () => {
    const period = digestPeriod('daily', '2026-12-01', 'Asia/Taipei');
    expect(period.days).toEqual(['2026-11-30']);
    expect(period.previousDays).toEqual(['2026-11-29']);
    expect(new Date(period.startMs).toISOString()).toBe('2026-11-29T16:00:00.000Z');
    expect(new Date(period.endMs).toISOString()).toBe('2026-11-30T16:00:00.000Z');
  });

  it('covers the seven days before, compared with the week before', () => {
    const period = digestPeriod('weekly', '2026-12-07', 'Asia/Taipei');
    expect(period.days).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(period.previousDays[0]).toBe('2026-11-23');
    expect(period.previousDays.at(-1)).toBe('2026-11-29');
    expect(period.endMs - period.startMs).toBe(7 * 24 * 3_600_000);
  });

  it('shifts days across months and years and names weekdays', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekdayOf('2026-12-07')).toBe(1);
    expect(() => shiftDay('12/07', 1)).toThrow(TypeError);
  });

  it('reads the local clock in the zone', () => {
    expect(minutesOfDay(Date.parse('2026-12-07T01:05:00Z'), 'Asia/Taipei')).toBe(9 * 60 + 5);
    expect(minutesOfDay(Date.parse('2026-12-07T16:00:00Z'), 'Asia/Taipei')).toBe(0);
    expect(minutesOfDay(Date.parse('2026-12-07T01:05:00Z'), 'UTC')).toBe(65);
  });
});
