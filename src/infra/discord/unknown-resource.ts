/**
 * Whether a Discord lookup failed because the resource no longer exists.
 *
 * Only these codes mean "gone for good". Every other failure (a network
 * error, a 5xx after the REST client's retries, a rate limit, Missing Access)
 * can clear on its own, so a caller that would delete or close something on
 * "gone" must treat those as "try again later" instead.
 */
const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_GUILD = 10004;
const UNKNOWN_MESSAGE = 10008;

const hasCode = (error: unknown, code: number): boolean =>
  error !== null && typeof error === 'object' && 'code' in error && error.code === code;

/** `10003` Unknown Channel: the channel or thread was deleted. */
export const isUnknownChannelError = (error: unknown): boolean => hasCode(error, UNKNOWN_CHANNEL);

/** `10004` Unknown Guild: the guild was deleted. */
export const isUnknownGuildError = (error: unknown): boolean => hasCode(error, UNKNOWN_GUILD);

/** `10008` Unknown Message: the message was deleted. */
export const isUnknownMessageError = (error: unknown): boolean => hasCode(error, UNKNOWN_MESSAGE);
