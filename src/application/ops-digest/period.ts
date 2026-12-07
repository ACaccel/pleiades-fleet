/**
 * Digest periods: the usage days a digest covers and the period it is
 * compared with. Days are `YYYY-MM-DD` in the digest time zone; a run on
 * `today` reports up to yesterday.
 */
import { usageDayEndMs } from '../usage';
import type { OpsDigestKind } from '../../persistence/schemas';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const parts = (day: string): readonly [number, number, number] => {
  const match = DAY.exec(day);
  if (match === null) throw new TypeError(`not a YYYY-MM-DD day: ${day}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

/** `day` moved by `days` calendar days. */
export const shiftDay = (day: string, days: number): string => {
  const [year, month, date] = parts(day);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
};

/** The weekday of `day`, `0` for Sunday, like `Date#getUTCDay`. */
export const weekdayOf = (day: string): number => {
  const [year, month, date] = parts(day);
  return new Date(Date.UTC(year, month - 1, date)).getUTCDay();
};

/** `count` consecutive days ending with `last`, oldest first. */
const daysEnding = (last: string, count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => shiftDay(last, index - count + 1));

export interface DigestPeriod {
  readonly kind: OpsDigestKind;
  readonly timeZone: string;
  /** The covered days, oldest first. */
  readonly days: readonly string[];
  /** The days of the period compared with, oldest first. */
  readonly previousDays: readonly string[];
  /** The instant the first day starts. */
  readonly startMs: number;
  /** The instant the last day ends. */
  readonly endMs: number;
}

const LENGTH: Readonly<Record<OpsDigestKind, number>> = { daily: 1, weekly: 7 };

/** The period a `kind` digest run on `today` covers: the day or week ending yesterday. */
export const digestPeriod = (
  kind: OpsDigestKind,
  today: string,
  timeZone: string,
): DigestPeriod => {
  const length = LENGTH[kind];
  const last = shiftDay(today, -1);
  const days = daysEnding(last, length);
  const first = days[0] ?? last;
  return {
    kind,
    timeZone,
    days,
    previousDays: daysEnding(shiftDay(first, -1), length),
    startMs: usageDayEndMs(shiftDay(first, -1), timeZone),
    endMs: usageDayEndMs(last, timeZone),
  };
};

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/** Minutes past local midnight at `atMs` in `timeZone`. */
export const minutesOfDay = (atMs: number, timeZone: string): number => {
  let formatter = clockFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clockFormatters.set(timeZone, formatter);
  }
  let hour = 0;
  let minute = 0;
  for (const part of formatter.formatToParts(atMs)) {
    if (part.type === 'hour') hour = Number(part.value);
    if (part.type === 'minute') minute = Number(part.value);
  }
  return hour * 60 + minute;
};
