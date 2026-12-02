/**
 * Permission bits for everything the bots write under the data and log
 * directories (archived attachments, transcripts, log files). They hold
 * message content and moderation evidence, so only the service user may read
 * them. Modes are passed explicitly instead of relying on the process umask,
 * which a launcher or shell can leave at a permissive default.
 */

/** Owner-only access for a directory the bot creates. */
export const PRIVATE_DIR_MODE = 0o700;

/** Owner read/write only for a file the bot creates. */
export const PRIVATE_FILE_MODE = 0o600;
