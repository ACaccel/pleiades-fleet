import { MessageReferenceType, MessageType, type Message } from 'discord.js';
import type { ThreadModerationRepo } from '../persistence/repositories/thread-moderation.repo';
import { isUnknownMessageError } from '../infra/discord/unknown-resource';

/** Follow only Discord-authenticated interaction and same-thread reply references. */
export const findThreadMessageSource = async (
  message: Message,
  botId: string,
  repo: Pick<ThreadModerationRepo, 'findMessageSource'> | undefined,
  remaining = 3,
): Promise<string | undefined> => {
  const actorId = message.interactionMetadata?.user.id ?? message.interaction?.user.id;
  if (actorId !== undefined) return actorId;
  const reference = message.reference;
  if (
    remaining === 0 ||
    message.type !== MessageType.Reply ||
    !reference?.messageId ||
    reference.type !== MessageReferenceType.Default ||
    reference.channelId !== message.channel.id ||
    (reference.guildId !== undefined && reference.guildId !== message.guildId)
  ) {
    return undefined;
  }
  if (repo === undefined) throw new Error('Thread moderation repository is unavailable');
  const stored = await repo.findMessageSource(botId, message.channel.id, reference.messageId);
  if (!stored.ok) throw stored.error;
  if (stored.value !== undefined) return stored.value;
  let original: Message;
  try {
    original = await message.channel.messages.fetch(reference.messageId);
  } catch (err) {
    // A removed original cannot be attributed. A message this bot removed for a
    // ban was stored above first, so this is one deleted by someone else.
    if (isUnknownMessageError(err)) {
      return undefined;
    }
    throw err;
  }
  if (original.channel.id !== message.channel.id || original.guildId !== message.guildId) {
    return undefined;
  }
  if (!original.author.bot) return original.author.id;
  return findThreadMessageSource(original, botId, repo, remaining - 1);
};
