import type { Message } from 'discord.js';

import { logError, type Logger } from '../../../core/logger';
import type { AttachmentCache } from '../../../infra/discord';

/**
 * Cache a freshly created message's attachments so a later deletion can
 * archive them from disk. Bot authors and DMs are out of scope: the
 * archive only ever records non-bot guild messages.
 */
export const cacheMessageAttachments = async (
  cache: AttachmentCache | undefined,
  logger: Logger | undefined,
  message: Message,
): Promise<void> => {
  if (cache === undefined) return;
  if (message.guildId === null) return;
  if (message.author.bot) return;
  if (message.attachments.size === 0) return;
  try {
    await cache.store(message.guildId, message.id, message.attachments.values());
  } catch (err: unknown) {
    logError(logger, message.guildId, err, {
      component: 'guild-events',
      message: 'attachment cache write failed',
    });
  }
};
