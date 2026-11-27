/**
 * Withdraw a link preview when the message it previews is deleted.
 *
 * A member who posts the wrong link deletes their message and expects the
 * bot's preview to go with it. Each preview reply the bot posts is recorded
 * against its original message id; when that original is deleted, the
 * recorded replies are deleted too.
 *
 * Records live in memory only, so previews posted before a restart are left
 * alone. Both maps are bounded by age and size: `messageDelete` only fires
 * for messages still in discord.js's per-channel cache, so an old record
 * would rarely be used anyway.
 *
 * A deletion can arrive while a preview is still being built, after the
 * reply request was sent but before it was recorded. Deleted originals are
 * therefore remembered briefly, and a reply recorded against one is deleted
 * on the spot instead of being left orphaned.
 */
import { DiscordAPIError, RESTJSONErrorCodes, type Message, type PartialMessage } from 'discord.js';

import type { Clock } from '../../../core/time';
import { logError, type Logger } from '../../../core/logger';

/** Long enough to cover a member noticing a wrong link; bounded for memory. */
const REPLY_RECORD_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REPLY_RECORDS = 5000;
/** Covers the slowest preview build: metadata, video download and upload. */
const WITHDRAWN_TTL_MS = 5 * 60 * 1000;
const MAX_WITHDRAWN = 1000;

const LOG_WITHDRAWN = 'social-link-preview: original message deleted; withdrew its preview';

interface Expiring {
  readonly expiresAt: number;
}

interface ReplyRecord extends Expiring {
  readonly replyIds: string[];
}

interface PreviewWithdrawalDeps {
  readonly clock: Clock;
  readonly logger: Logger;
}

/** Drop expired entries from the front, then the oldest beyond `max`. */
const prune = <V extends Expiring>(map: Map<string, V>, now: number, max: number): void => {
  for (const [key, value] of map) {
    if (value.expiresAt > now && map.size <= max) break;
    map.delete(key);
  }
};

const isUnknownMessage = (err: unknown): boolean =>
  err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownMessage;

export class PreviewWithdrawal {
  /** Insertion order is expiry order, because every TTL is the same. */
  private readonly replies = new Map<string, ReplyRecord>();
  private readonly withdrawn = new Map<string, Expiring>();

  public constructor(private readonly deps: PreviewWithdrawalDeps) {}

  /** Record a preview reply posted for `original`. */
  public recordReply(original: Message, reply: Message): void {
    const now = this.deps.clock.now();
    prune(this.withdrawn, now, MAX_WITHDRAWN);
    if (this.withdrawn.has(original.id)) {
      void this.deleteReply(original.guildId, () => reply.delete());
      return;
    }
    prune(this.replies, now, MAX_REPLY_RECORDS);
    const record = this.replies.get(original.id);
    if (record !== undefined) {
      record.replyIds.push(reply.id);
      return;
    }
    this.replies.set(original.id, {
      expiresAt: now + REPLY_RECORD_TTL_MS,
      replyIds: [reply.id],
    });
  }

  /**
   * Delete every recorded preview reply of a deleted `original`.
   * `alreadyDeleted` names replies gone with it, such as in the same purge.
   */
  public async withdraw(
    original: Message | PartialMessage,
    alreadyDeleted: (messageId: string) => boolean = () => false,
  ): Promise<void> {
    const now = this.deps.clock.now();
    prune(this.withdrawn, now, MAX_WITHDRAWN);
    this.withdrawn.delete(original.id);
    this.withdrawn.set(original.id, { expiresAt: now + WITHDRAWN_TTL_MS });

    const record = this.replies.get(original.id);
    if (record === undefined) return;
    this.replies.delete(original.id);
    if (record.expiresAt <= now) return;

    for (const replyId of record.replyIds) {
      if (alreadyDeleted(replyId)) continue;
      await this.deleteReply(original.guildId, () => original.channel.messages.delete(replyId));
    }
    this.deps.logger.debug(
      {
        guildId: original.guildId,
        channelId: original.channelId,
        messageId: original.id,
        replies: record.replyIds.length,
      },
      LOG_WITHDRAWN,
    );
  }

  /** A reply someone already removed is the outcome we wanted, not a failure. */
  private async deleteReply(guildId: string | null, remove: () => Promise<unknown>): Promise<void> {
    try {
      await remove();
    } catch (err: unknown) {
      if (!isUnknownMessage(err)) logError(this.deps.logger, guildId, err);
    }
  }
}
