/**
 * Apply the configured strategy to the user's original message after a
 * preview has been posted.
 *
 * Suppressing or deleting another user's message requires `ManageMessages`
 * in the channel. It is checked first; when missing, the original is left
 * intact and the fact is logged at debug level, so the feature degrades to
 * reply-only rather than failing. Every Discord call is wrapped so a
 * permission or race failure can never throw out of the event handler.
 *
 * Timing: Discord generates the auto-embed asynchronously, sometimes after
 * the preview is posted, and setting SUPPRESS_EMBEDS before that does not
 * reliably hide the late embed. A suppressed message is therefore handed to
 * the {@link LateEmbedGuard}, which suppresses it again when the embed
 * arrives.
 */
import { PermissionFlagsBits, type Message } from 'discord.js';

import { logError, type Logger } from '../../../core/logger';
import type { LateEmbedGuard } from './late-embed-guard';

type OriginalMessageStrategy = 'suppress' | 'delete' | 'leave';

/** Centralised operator-facing log message (no scattered literals). */
const LOG_MISSING_PERMISSION =
  'social-link-preview: missing ManageMessages; left original message intact';

export const applyOriginalMessageStrategy = async (
  message: Message,
  strategy: OriginalMessageStrategy,
  logger: Logger,
  lateEmbeds?: Pick<LateEmbedGuard, 'watch' | 'forget'>,
): Promise<void> => {
  if (strategy === 'leave') return;

  try {
    // Permissions are only resolvable for a guild message; `inGuild`
    // narrows the channel to one exposing `permissionsFor`.
    if (!message.inGuild()) return;
    const botUser = message.client.user;
    if (botUser === null) return;

    const permissions = message.channel.permissionsFor(botUser);
    if (permissions === null || !permissions.has(PermissionFlagsBits.ManageMessages)) {
      logger.debug({ strategy, channelId: message.channelId }, LOG_MISSING_PERMISSION);
      return;
    }

    if (strategy === 'suppress') {
      // Watch before the request: the embed can arrive while it is in flight.
      lateEmbeds?.watch(message.id);
      try {
        await message.suppressEmbeds(true);
      } catch (err: unknown) {
        lateEmbeds?.forget(message.id);
        throw err;
      }
    } else {
      await message.delete();
    }
  } catch (err: unknown) {
    // A race (message already deleted) or transient API failure must not
    // surface — the preview is already posted.
    logError(logger, message.guildId, err);
  }
};
