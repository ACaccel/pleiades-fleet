/**
 * Whether a member lookup failed because the user is not in the guild:
 * `10007` Unknown Member or `10013` Unknown User. Other failures, such as
 * network or permission errors, are real faults the caller must surface.
 */
export const isUnknownMemberError = (error: unknown): boolean =>
  error !== null &&
  typeof error === 'object' &&
  'code' in error &&
  (error.code === 10007 || error.code === 10013);
