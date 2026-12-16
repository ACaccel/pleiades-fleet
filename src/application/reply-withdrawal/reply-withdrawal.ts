/**
 * Withdraw a bot's replies when the member message they answer is deleted.
 *
 * A member who posts the wrong link, or regrets a question, deletes their
 * message and expects the bot's answer to go with it. Every reply a feature
 * records here is linked to the message it answers; when that message is
 * deleted, the linked replies are deleted too.
 *
 * Links are kept in two places. The guild database is what makes withdrawal
 * survive a restart. The in-memory copy covers a bot without a database, a
 * database outage, and the moment before a link is stored. Both are bounded:
 * stored links expire after {@link REPLY_LINK_TTL_MS}, memory by age and size.
 *
 * A deletion can arrive while a reply is still being produced, after the
 * request was sent but before it was recorded. Deleted messages are therefore
 * remembered briefly, and a reply recorded against one is deleted on the spot
 * instead of being left orphaned.
 */
import { logError, type Logger } from '../../core/logger';
import type { Clock } from '../../core/time';
import type { ReplyLinkRepo } from '../../persistence/repositories';

/** How long a stored link lets a deleted message take its replies with it. */
export const REPLY_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_REPLY_RECORDS = 5000;
/** Covers the slowest reply: metadata, a video download and upload, or an LLM answer. */
const WITHDRAWN_TTL_MS = 5 * 60 * 1000;
const MAX_WITHDRAWN = 1000;
/** Discord's "Unknown Message": the reply is already gone. */
const UNKNOWN_MESSAGE = 10008;

const LOG_WITHDRAWN = 'reply withdrawal: answered message deleted; withdrew its replies';

/** The member message a reply answers. */
export interface AnsweredMessage {
  readonly id: string;
  readonly guildId: string | null;
  readonly channelId: string;
}

/** What a feature needs in order to make its replies withdrawable. */
export interface ReplyRecorder {
  /** Link `reply` to the message it answers. Never throws or rejects. */
  recordReply(original: AnsweredMessage, reply: { readonly id: string }): void;
}

export interface ReplyWithdrawalDeps {
  readonly botId: string;
  readonly clock: Clock;
  readonly logger: Logger;
  /** The guild's link store, or `undefined` while its database is unavailable. */
  readonly getRepo: (guildId: string) => ReplyLinkRepo | undefined;
  /** Delete one message; rejects with Discord's error. */
  readonly deleteMessage: (channelId: string, messageId: string) => Promise<void>;
}

interface Expiring {
  readonly expiresAt: number;
}

interface ReplyRecord extends Expiring {
  readonly replyIds: string[];
}

/** Drop expired entries from the front, then the oldest beyond `max`. */
const prune = <V extends Expiring>(map: Map<string, V>, now: number, max: number): void => {
  for (const [key, value] of map) {
    if (value.expiresAt > now && map.size <= max) break;
    map.delete(key);
  }
};

const isUnknownMessage = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === UNKNOWN_MESSAGE;

export class ReplyWithdrawal implements ReplyRecorder {
  /** Insertion order is expiry order, because every TTL is the same. */
  private readonly replies = new Map<string, ReplyRecord>();
  private readonly withdrawn = new Map<string, Expiring>();

  public constructor(private readonly deps: ReplyWithdrawalDeps) {}

  public recordReply(original: AnsweredMessage, reply: { readonly id: string }): void {
    const now = this.deps.clock.now();
    prune(this.withdrawn, now, MAX_WITHDRAWN);
    if (this.withdrawn.has(original.id)) {
      void this.deleteReply(original.guildId, original.channelId, reply.id);
      return;
    }
    prune(this.replies, now, MAX_REPLY_RECORDS);
    const record = this.replies.get(original.id);
    if (record !== undefined) {
      record.replyIds.push(reply.id);
    } else {
      this.replies.set(original.id, { expiresAt: now + REPLY_LINK_TTL_MS, replyIds: [reply.id] });
    }
    void this.store(original, reply.id, now);
  }

  /**
   * Delete every reply linked to the deleted `messageIds` of one channel.
   * Replies named in `messageIds` went in the same deletion and are skipped.
   */
  public async withdraw(
    guildId: string,
    channelId: string,
    messageIds: readonly string[],
  ): Promise<void> {
    const now = this.deps.clock.now();
    prune(this.withdrawn, now, MAX_WITHDRAWN);
    const deleted = new Set(messageIds);
    const replyIds = new Set<string>();
    for (const messageId of messageIds) {
      this.withdrawn.delete(messageId);
      this.withdrawn.set(messageId, { expiresAt: now + WITHDRAWN_TTL_MS });
      const record = this.replies.get(messageId);
      if (record === undefined) continue;
      this.replies.delete(messageId);
      if (record.expiresAt > now) record.replyIds.forEach((id) => replyIds.add(id));
    }
    for (const id of await this.takeStored(guildId, messageIds, now)) replyIds.add(id);

    const targets = [...replyIds].filter((id) => !deleted.has(id));
    if (targets.length === 0) return;
    for (const replyId of targets) {
      await this.deleteReply(guildId, channelId, replyId);
    }
    this.deps.logger.debug(
      { guildId, channelId, messages: messageIds.length, replies: targets.length },
      LOG_WITHDRAWN,
    );
  }

  private async store(original: AnsweredMessage, replyId: string, now: number): Promise<void> {
    if (original.guildId === null) return;
    try {
      const repo = this.deps.getRepo(original.guildId);
      if (repo === undefined) return;
      const stored = await repo.record(
        this.deps.botId,
        original.channelId,
        original.id,
        replyId,
        new Date(now + REPLY_LINK_TTL_MS),
      );
      if (!stored.ok) logError(this.deps.logger, original.guildId, stored.error);
    } catch (err: unknown) {
      logError(this.deps.logger, original.guildId, err);
    }
  }

  /** Stored reply ids of `messageIds`; a store failure leaves only the in-memory links. */
  private async takeStored(
    guildId: string,
    messageIds: readonly string[],
    now: number,
  ): Promise<readonly string[]> {
    try {
      const repo = this.deps.getRepo(guildId);
      if (repo === undefined) return [];
      const taken = await repo.take(this.deps.botId, messageIds, new Date(now));
      if (!taken.ok) {
        logError(this.deps.logger, guildId, taken.error);
        return [];
      }
      return taken.value.flatMap((link) => link.replyIds);
    } catch (err: unknown) {
      logError(this.deps.logger, guildId, err);
      return [];
    }
  }

  /** A reply someone already removed is the outcome we wanted, not a failure. */
  private async deleteReply(
    guildId: string | null,
    channelId: string,
    replyId: string,
  ): Promise<void> {
    try {
      await this.deps.deleteMessage(channelId, replyId);
    } catch (err: unknown) {
      if (!isUnknownMessage(err)) logError(this.deps.logger, guildId, err);
    }
  }
}
