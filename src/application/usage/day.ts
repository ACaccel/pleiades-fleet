/**
 * Usage days: `YYYY-MM-DD` in the usage time zone, so every bot and guild
 * splits days at the same instant.
 */
import { zonedTimeToEpoch } from '../../core/time';

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
};

/** The usage day containing `atMs`. */
export const usageDayOf = (atMs: number, timeZone: string): string => {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of formatterFor(timeZone).formatToParts(atMs)) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The instant `day` ends (midnight starting the next day) in `timeZone`.
 *
 * @throws {TypeError} when `day` is not `YYYY-MM-DD`.
 */
export const usageDayEndMs = (day: string, timeZone: string): number => {
  const match = DAY_PATTERN.exec(day);
  if (match === null) throw new TypeError(`usageDayEndMs: not a YYYY-MM-DD day: ${day}`);
  const [, year, month, date] = match;
  return zonedTimeToEpoch(
    { year: Number(year), month: Number(month), day: Number(date) + 1, hour: 0, minute: 0 },
    timeZone,
  );
};

/**
 * Remembers the current usage day until it ends, so the hot path formats a
 * date only once per day instead of once per event.
 */
export class UsageDayCache {
  private day = '';
  private endsAt = Number.NEGATIVE_INFINITY;
  private startsAt = Number.POSITIVE_INFINITY;

  public constructor(private readonly timeZone: string) {}

  public dayOf(atMs: number): string {
    if (atMs >= this.startsAt && atMs < this.endsAt) return this.day;
    this.day = usageDayOf(atMs, this.timeZone);
    this.endsAt = usageDayEndMs(this.day, this.timeZone);
    // Guards a clock that moves backwards across midnight.
    this.startsAt = Math.min(atMs, this.endsAt);
    return this.day;
  }
}
