/**
 * Normalise a caught value into an `Error`.
 *
 * `catch` binds `unknown`, and a rejection reason can be any value. Log
 * serialisers and `cause` chains expect an `Error`, so a non-`Error` value
 * is wrapped with its string form as the message; an `Error` (including any
 * subclass) is returned unchanged so its stack and fields survive.
 */
export const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));
