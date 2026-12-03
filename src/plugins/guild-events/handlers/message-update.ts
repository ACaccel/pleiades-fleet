import type { Message, PartialMessage } from 'discord.js';

import { logGuildEvent } from '../../../core/logger';
import { messageUpdateView } from '../views';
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
 * Record a content edit locally and mirror it as a card unless the channel's
 * disclosure is suppressed.
 */
export const handleMessageUpdate = async (
  deps: GuildEventsDeps,
  ctx: CardContext,
  oldMessage: Message | PartialMessage,
  newMessage: Message | PartialMessage,
): Promise<void> => {
  const { registry, logger } = deps;
  // Relevance guards: skip when either content side is missing, identical, or
  // the author / guild is unresolvable. These also filter the partial-message
  // edge that pre-cache messages emit. They are relevance filters ("is there a
  // textual change worth recording at all"), not disclosure filters, so they
  // stay BEFORE the rank check; the guild guard also puts a guild id in hand.
  if (oldMessage.content === null || oldMessage.content === undefined) return;
  if (newMessage.content === null || newMessage.content === undefined) return;
  if (oldMessage.content === newMessage.content) return;
  if (newMessage.guild === null || newMessage.guildId === null) return;
  if (newMessage.author === null || oldMessage.author === null) return;
  if (newMessage.author.bot) return;

  // Hydrate partials before recording so the local audit captures full content
  // even for channels the mirror will skip.
  await fetchPartialMessage(oldMessage, logger, newMessage.guildId);
  await fetchPartialMessage(newMessage, logger, newMessage.guildId);

  // Rank gates DISCLOSURE only: a channel above the `guild_events` ceiling is
  // withheld from the Discord `event` channel but still recorded locally below.
  if (!mirrorSuppressed(deps, newMessage.guildId, oldMessage)) {
    const eventChannel = resolveEventChannel(registry, newMessage.guildId);
    if (eventChannel !== undefined) {
      const view = messageUpdateView(
        {
          author: actorOf(newMessage.author),
          channelId: newMessage.channel.id,
          before: oldMessage.content,
          after: newMessage.content,
          url: newMessage.url,
          at: ctx.clock.now(),
        },
        ctx.translator.t.bind(ctx.translator),
      );
      await safeSend(eventChannel, view, logger, newMessage.guildId, 'message_update');
    }
  }

  // Local audit record — unconditional, regardless of rank or event-channel
  // presence. Stable ids (`userId` / `channelId` / `messageId`) make the line
  // independently usable, since display / channel names change and collide.
  // `?.name` tolerates a channel missing from the cache.
  const channelName = newMessage.guild.channels.cache.get(newMessage.channel.id)?.name;
  const details: Record<string, unknown> = {
    user: newMessage.author.username,
    userId: newMessage.author.id,
    channel: channelName ?? '<unknown>',
    channelId: newMessage.channel.id,
    messageId: newMessage.id,
    oldMessage: oldMessage.content,
    newMessage: newMessage.content,
  };
  // Edits cannot add attachments via Discord and the message still exists, so
  // record only their metadata here — the binary archival is a delete concern.
  const updatedAttachmentUrls = newMessage.attachments.map((a) => a.url);
  if (updatedAttachmentUrls.length > 0) {
    details['attachments'] = updatedAttachmentUrls;
  }
  logGuildEvent(logger, newMessage.guildId, 'message_update', details, newMessage.guild.name);
};
