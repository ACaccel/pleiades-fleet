import { parseDurationMinutes } from '@core/scheduling';

/** Discord cannot bound a duration's value, only the text's length. */
export const BAN_DURATION_MAX_LENGTH = 20;

/**
 * The minutes a typed ban length such as `30m` or `1h30m` stands for;
 * `undefined` when it is not a whole number of minutes from one to
 * `maxMinutes`.
 */
export const readBanMinutes = (text: string, maxMinutes: number): number | undefined => {
  const minutes = parseDurationMinutes(text);
  return minutes === null || minutes < 1 || minutes > maxMinutes ? undefined : minutes;
};

/** The longest timed `/thread ban`; a longer ban is a permanent one. */
export const MAX_THREAD_BAN_MINUTES = 365 * 24 * 60;
