import { describe, expect, it } from 'vitest';
import {
  formatPublishTime,
  formatPublishTimeInput,
  MAX_SCHEDULE_AHEAD_MS,
  parsePublishTime,
  publishTimeProblem,
} from '../../../../src/application/announcement/publish-time';

// 2026-12-02 12:00 in Asia/Taipei (UTC+8).
const NOW = Date.UTC(2026, 11, 2, 4, 0);
const t = (key: string, params?: Record<string, string | number>): string =>
  key === 'replies:announce.time_format' && params
    ? `${params.month}/${params.day}(${params.weekday})${params.time}`
    : key.replace('replies:announce.weekday.', 'w');

describe('parsePublishTime', () => {
  it('reads the time in the server zone', () => {
    expect(parsePublishTime('2026-12-05 20:00', NOW, 'Asia/Taipei')).toEqual({
      kind: 'at',
      at: Date.UTC(2026, 11, 5, 12, 0),
    });
    expect(parsePublishTime('2026/12/5 8:05', NOW, 'UTC')).toEqual({
      kind: 'at',
      at: Date.UTC(2026, 11, 5, 8, 5),
    });
  });

  it('treats blank as publish now', () => {
    expect(parsePublishTime('   ', NOW, 'Asia/Taipei')).toEqual({ kind: 'now' });
  });

  it.each([
    ['tomorrow 8pm', 'invalid'],
    ['2026-13-01 10:00', 'invalid'],
    ['2026-02-30 10:00', 'invalid'],
    ['2026-12-05 24:00', 'invalid'],
    ['2026-12-02 12:00', 'past'],
    ['2026-12-01 23:59', 'past'],
    ['2027-01-02 12:01', 'too_far'],
  ])('refuses %s as %s', (raw, problem) => {
    expect(parsePublishTime(raw, NOW, 'Asia/Taipei')).toEqual({ kind: 'problem', problem });
  });

  it('refuses a wall-clock time a daylight-saving change skips', () => {
    const march = Date.UTC(2026, 2, 1);
    expect(parsePublishTime('2026-03-08 02:30', march, 'America/New_York')).toEqual({
      kind: 'problem',
      problem: 'invalid',
    });
  });

  it('accepts exactly 30 days ahead', () => {
    expect(publishTimeProblem(NOW + MAX_SCHEDULE_AHEAD_MS, NOW)).toBeUndefined();
    expect(publishTimeProblem(NOW + MAX_SCHEDULE_AHEAD_MS + 1, NOW)).toBe('too_far');
    expect(publishTimeProblem(NOW, NOW)).toBe('past');
  });
});

describe('formatting', () => {
  it('shows the server-zone time with its weekday, adding the year only when it differs', () => {
    const at = Date.UTC(2026, 11, 5, 12, 0);
    expect(formatPublishTime(at, 'Asia/Taipei', t, NOW)).toBe('12/05(w6)20:00');
    expect(formatPublishTime(Date.UTC(2027, 0, 1, 1, 0), 'Asia/Taipei', t, NOW)).toBe(
      '2027/01/01(w5)09:00',
    );
  });

  it('round-trips the modal input form', () => {
    const at = Date.UTC(2026, 11, 5, 12, 0);
    expect(formatPublishTimeInput(at, 'Asia/Taipei')).toBe('2026-12-05 20:00');
    expect(parsePublishTime(formatPublishTimeInput(at, 'Asia/Taipei'), NOW, 'Asia/Taipei')).toEqual(
      { kind: 'at', at },
    );
  });
});
