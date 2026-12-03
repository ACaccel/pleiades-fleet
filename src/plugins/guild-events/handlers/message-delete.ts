import type { Message, PartialMessage, TextChannel } from 'discord.js';

import { logError, logGuildEvent, type Logger } from '../../../core/logger';
import {
  archiveDeletedAttachments,
  type ArchivedFile,
  type AttachmentCache,
} from '../../../infra/discord';
import { prepareDeletionFiles, uploadLimitsFor } from '../deletion-files';
import { messageDeleteView } from '../views';
import {
  actorOf,
  fetchPartialMessage,
  mirrorSuppressed,
  resolveEventChannel,
  safeSend,
  type CardContext,
  type GuildEventsDeps,
} from './shared';

/**
 * Record a deletion locally, archive its attachments, and mirror it as a card
 * (with the archived copies) unless the channel's disclosure is suppressed.
 */
export const handleMessageDelete = async (
  deps: GuildEventsDeps,
  ctx: CardContext,
  message: Message | PartialMessage,
): Promise<void> => {
  const { registry, logger, cache } = deps;
  if (message.guild === null || message.guildId === null) return;
  if (message.author === null) return;
  if (message.author.bot) return;

  // Hydrate before reading content / attachments. A deleted message's
  // `fetch()` rejects with `Unknown Message`; the helper tolerates that so the
  // unconditional local record below still runs on the cached partial.
  await fetchPartialMessage(message, logger, message.guildId);

  // Rank gates DISCLOSURE only — see handleMessageUpdate. The local record
  // (attachment archival + audit line) runs regardless of this flag.
  const suppressed = mirrorSuppressed(deps, message.guildId, message);

  // Local audit record — unconditional, regardless of rank or event-channel
  // presence, so deletions are traceable even for private channels and when
  // the mirror is offline. Stable ids correlate the line independently.
  //
  // Written BEFORE the archival: the record is the one thing that must always
  // survive, so nothing that touches the disk gets to run ahead of it.
  const channelName = message.guild.channels.cache.get(message.channel.id)?.name;
  const attachmentUrls = message.attachments.map((a) => a.url);
  const details: Record<string, unknown> = {
    user: message.author.username,
    userId: message.author.id,
    channel: channelName ?? '<unknown>',
    channelId: message.channel.id,
    messageId: message.id,
    message: message.content ?? '',
  };
  if (attachmentUrls.length > 0) {
    details['attachments'] = attachmentUrls;
  }
  logGuildEvent(logger, message.guildId, 'message_delete', details, message.guild.name);

  // Archived before the card is sent, because the card uploads the archived
  // copies instead of linking CDN URLs Discord is about to purge.
  const archived = await archiveDeletedMessageAttachments(cache, logger, message);

  if (!suppressed) {
    const eventChannel = resolveEventChannel(registry, message.guildId);
    if (eventChannel !== undefined) {
      await sendMessageDeleteCard(
        eventChannel,
        { message, author: message.author, guildId: message.guildId },
        archived,
        ctx,
        logger,
      );
    }
  }
};

/** The deleted message with the fields `handleMessageDelete` has already proven present. */
interface DeletedMessage {
  readonly message: Message | PartialMessage;
  readonly author: NonNullable<Message['author']>;
  readonly guildId: string;
}

/**
 * Mirror a deletion with the archived copies of its attachments uploaded
 * alongside the card. Anything that does not fit Discord's upload limits keeps
 * its CDN link; if the upload itself is rejected (413, a permission gap) the
 * card is sent once more without files, so the log is never lost.
 */
const sendMessageDeleteCard = async (
  channel: TextChannel,
  { message, author, guildId }: DeletedMessage,
  archived: readonly ArchivedFile[],
  ctx: CardContext,
  logger: Logger,
): Promise<void> => {
  const t = ctx.translator.t.bind(ctx.translator);
  const linked = message.attachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.name,
    url: attachment.url,
    contentType: attachment.contentType,
  }));
  const base = {
    author: actorOf(author),
    channelId: message.channel.id,
    content: message.content ?? '',
    at: ctx.clock.now(),
  };
  const linksOnly = messageDeleteView({ ...base, attachments: linked }, t);
  if (archived.length === 0) {
    await safeSend(channel, linksOnly, logger, guildId, 'message_delete');
    return;
  }

  let prepared: Awaited<ReturnType<typeof prepareDeletionFiles>>;
  try {
    prepared = await prepareDeletionFiles(
      linked,
      archived,
      uploadLimitsFor(message.guild?.premiumTier),
    );
  } catch (err: unknown) {
    logError(logger, guildId, err);
    await safeSend(channel, linksOnly, logger, guildId, 'message_delete');
    return;
  }
  const view = messageDeleteView({ ...base, attachments: prepared.attachments }, t);
  if (prepared.files.length === 0) {
    await safeSend(channel, view, logger, guildId, 'message_delete');
    return;
  }
  try {
    await channel.send({ ...view, files: [...prepared.files] });
  } catch (err: unknown) {
    logError(
      logger,
      guildId,
      new Error(
        `guild-events: sending message_delete card with files failed, retrying without: ${String(err)}`,
      ),
    );
    await safeSend(channel, linksOnly, logger, guildId, 'message_delete');
  }
};

/**
 * Archive a deleted message's attachments — unconditional, regardless of rank,
 * and for every attachment including images the card separately previews.
 * Resolves to the files the cache moved into the archive, which the card uploads.
 *
 * The cache comes first and without a network call: Discord purges the CDN
 * object nearly synchronously with the deletion, so a download started here
 * usually 404s.
 *
 * The download runs whenever the cache came up short of the message's own
 * attachment count, not only on a total miss: a partially cached message would
 * otherwise report a hit and quietly abandon the rest. It may re-archive a file
 * the cache already moved, and a duplicate forensic copy is much cheaper than a
 * missing one.
 */
const archiveDeletedMessageAttachments = async (
  cache: AttachmentCache | undefined,
  logger: Logger | undefined,
  message: Message | PartialMessage,
): Promise<readonly ArchivedFile[]> => {
  const guildId = message.guildId;
  if (guildId === null) return [];
  let archivedFromCache: readonly ArchivedFile[] = [];
  try {
    archivedFromCache = cache === undefined ? [] : await cache.archiveCached(guildId, message.id);
  } catch (err: unknown) {
    logError(logger, guildId, err);
  }
  if (archivedFromCache.length < message.attachments.size) {
    // Fire-and-forget: the helper bounds its own concurrency and has its own
    // try/catch per file.
    void archiveDeletedAttachments(logger, guildId, message.id, message.attachments.values());
  }
  return archivedFromCache;
};
