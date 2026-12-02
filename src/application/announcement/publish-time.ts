/**
 * Publish times for `/announce`: typed as `YYYY-MM-DD HH:mm` in the
 * server's configured time zone, shown back in the same zone.
 */
import type { BoundTranslate } from '../../core/i18n';
import { zonedTimeToEpoch } from '../../core/time';

/** A post may be scheduled at most this far ahead. */
export const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 60 * 60 * 1000;

export type PublishTimeProblem = 'invalid' | 'past' | 'too_far';
export type PublishTimeResult =
  | { readonly kind: 'now' }
  | { readonly kind: 'at'; readonly at: number }
  | { readonly kind: 'problem'; readonly problem: PublishTimeProblem };

const PATTERN = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})$/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly weekday: number;
}

const wallClockOf = (at: number, timeZone: string): WallClock => {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
  });
  for (const part of format.formatToParts(at)) parts[part.type] = part.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday ?? ''),
  };
};

/** `past` or `too_far` when `at` cannot be scheduled at `now`. */
export const publishTimeProblem = (at: number, now: number): PublishTimeProblem | undefined => {
  if (at <= now) return 'past';
  return at - now > MAX_SCHEDULE_AHEAD_MS ? 'too_far' : undefined;
};

/**
 * Blank means publish now. A wall-clock time that does not exist in the
 * zone (31 April, a daylight-saving gap) is invalid rather than shifted.
 */
export const parsePublishTime = (raw: string, now: number, timeZone: string): PublishTimeResult => {
  const text = raw.trim();
  if (text === '') return { kind: 'now' };
  const match = PATTERN.exec(text);
  if (!match) return { kind: 'problem', problem: 'invalid' };
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59)
    return { kind: 'problem', problem: 'invalid' };
  const at = zonedTimeToEpoch({ year, month, day, hour, minute }, timeZone);
  const back = wallClockOf(at, timeZone);
  if (
    back.year !== year ||
    back.month !== month ||
    back.day !== day ||
    back.hour !== hour ||
    back.minute !== minute
  )
    return { kind: 'problem', problem: 'invalid' };
  const problem = publishTimeProblem(at, now);
  return problem ? { kind: 'problem', problem } : { kind: 'at', at };
};

const pad = (value: number): string => String(value).padStart(2, '0');

/** The modal's input form of `at`, for pre-filling an edit. */
export const formatPublishTimeInput = (at: number, timeZone: string): string => {
  const wall = wallClockOf(at, timeZone);
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)} ${pad(wall.hour)}:${pad(wall.minute)}`;
};

/** A short local time such as `Fri 12/05 20:00`; the year appears only when it differs from now. */
export const formatPublishTime = (
  at: number,
  timeZone: string,
  t: BoundTranslate,
  now: number,
): string => {
  const wall = wallClockOf(at, timeZone);
  const text = t('replies:announce.time_format', {
    month: pad(wall.month),
    day: pad(wall.day),
    weekday: t(`replies:announce.weekday.${wall.weekday}`),
    time: `${pad(wall.hour)}:${pad(wall.minute)}`,
  });
  return wall.year === wallClockOf(now, timeZone).year ? text : `${wall.year}/${text}`;
};
