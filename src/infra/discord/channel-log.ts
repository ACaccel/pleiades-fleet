/** Discord-channel audit log helper. */
import type { Channel, MessageCreateOptions } from 'discord.js';

import type { Logger } from '../../core/logger';

/**
 * Send one log message to a guild channel. The structured `logger`
 * receives any send failure so the caller does not have to wrap a
 * try/catch around every audit-channel mirror.
 */
export const sendChannelLog = async (
  logger: Logger | undefined,
  channel: Channel | undefined,
  message: string | MessageCreateOptions,
): Promise<void> => {
  try {
    if (!channel?.isSendable()) return;
    await channel.send(message);
  } catch (e) {
    logger?.error(
      { err: e instanceof Error ? e : new Error(String(e)) },
      'sendChannelLog: send failed',
    );
  }
};
