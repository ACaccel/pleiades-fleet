import type { Message, PartialMessage, Snowflake } from 'discord.js';

import { logError, logGuildEvent, type Logger } from '../../../core/logger';
import type { AttachmentCache } from '../../../infra/discord';

/**
 * Rescue the cached attachments of a bulk-deleted batch. Discord emits
 * no per-message `messageDelete` for a bulk purge, so without this the
 * cached copies would sit untouched until the TTL sweep removed them.
 *
 * No card and no message content: a bulk purge carries neither the
 * hydrated content the mirror would need nor a per-message disclosure
 * decision. What it does emit is one audit line per rescued message, so
 * every file the archive gains is reconcilable against the log rather
 * than appearing there unexplained.
 *
 * Only runs while the attachment cache is enabled — with it off there is
 * nothing local to rescue and a bulk purge leaves no archive, exactly as
 * before this path existed.
 */
export const handleMessageDeleteBulk = async (
  cache: AttachmentCache | undefined,
  logger: Logger | undefined,
  messages: ReadonlyMap<Snowflake, Message | PartialMessage>,
): Promise<void> => {
  if (cache === undefined) return;
  for (const message of messages.values()) {
    const guildId = message.guildId;
    if (guildId === null) continue;
    // Isolated per message: a batch can carry a hundred, and one bad
    // entry must not abandon the rest of them.
    try {
      const archived = (await cache.archiveCached(guildId, message.id)).length;
      if (archived === 0) continue;
      logGuildEvent(
        logger,
        guildId,
        'message_delete',
        {
          channelId: message.channel.id,
          messageId: message.id,
          source: 'bulk',
          archivedAttachments: archived,
        },
        message.guild?.name ?? '<unknown>',
      );
    } catch (err: unknown) {
      logError(logger, guildId, err);
    }
  }
};
