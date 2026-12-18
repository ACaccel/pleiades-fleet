import { parseDurationSeconds } from '@core/scheduling';

/** Discord cannot bound a duration's value, only the text's length. */
export const BAN_DURATION_MAX_LENGTH = 20;

/**
 * The seconds a typed ban length such as `90s` or `1h30m` stands for;
 * `undefined` when it is not between one second and `maxSeconds`.
 */
export const readBanSeconds = (text: string, maxSeconds: number): number | undefined => {
  const seconds = parseDurationSeconds(text);
  return seconds === null || seconds < 1 || seconds > maxSeconds ? undefined : seconds;
};

/** The longest timed `/thread ban`; a longer ban is a permanent one. */
export const MAX_THREAD_BAN_SECONDS = 365 * 24 * 60 * 60;
