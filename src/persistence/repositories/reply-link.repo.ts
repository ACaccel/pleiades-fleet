import type { DatabaseError } from '../../core/errors';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { databaseErrorFrom, dbResult } from '../error-translator';

/** The replies one bot posted to one member message. */
export interface ReplyLink {
  readonly messageId: string;
  readonly channelId: string;
  readonly replyIds: readonly string[];
}

/** Links a member's message to the bot messages that answer it. */
export interface ReplyLinkRepo {
  /**
   * Add `replyId` to the replies `botId` posted to `messageId`. The first
   * reply fixes the expiry; later ones never extend it.
   */
  record(
    botId: string,
    channelId: string,
    messageId: string,
    replyId: string,
    expiresAt: Date,
  ): Promise<Result<void, DatabaseError>>;
  /**
   * Remove and return the unexpired links of `messageIds`, so each reply is
   * handed out once. Messages without a link are absent from the answer.
   */
  take(
    botId: string,
    messageIds: readonly string[],
    now: Date,
  ): Promise<Result<readonly ReplyLink[], DatabaseError>>;
}

export class MongoReplyLinkRepo implements ReplyLinkRepo {
  public constructor(private readonly conn: GuildConnection) {}

  public async record(
    botId: string,
    channelId: string,
    messageId: string,
    replyId: string,
    expiresAt: Date,
  ): Promise<Result<void, DatabaseError>> {
    const operation = 'MongoReplyLinkRepo.record';
    return dbResult(operation, async () => {
      const key = { bot_id: botId, message_id: messageId };
      const write = (): Promise<unknown> =>
        this.conn.models.ReplyLink.updateOne(
          key,
          {
            $addToSet: { reply_ids: replyId },
            $setOnInsert: { ...key, channel_id: channelId, expires_at: expiresAt },
          },
          { upsert: true, runValidators: true },
        ).exec();
      try {
        await write();
      } catch (raw: unknown) {
        if (databaseErrorFrom(raw, { operation }).code !== 'DATABASE_DUPLICATE_KEY') throw raw;
        // Two first replies raced on the upsert; the loser now updates the winner's row.
        await write();
      }
    });
  }

  public async take(
    botId: string,
    messageIds: readonly string[],
    now: Date,
  ): Promise<Result<readonly ReplyLink[], DatabaseError>> {
    return dbResult('MongoReplyLinkRepo.take', async () => {
      if (messageIds.length === 0) return [];
      const filter = { bot_id: botId, message_id: { $in: [...messageIds] } };
      const docs = await this.conn.models.ReplyLink.find(filter)
        .select({ message_id: 1, channel_id: 1, reply_ids: 1, expires_at: 1 })
        .lean()
        .exec();
      if (docs.length === 0) return [];
      await this.conn.models.ReplyLink.deleteMany({
        _id: { $in: docs.map((doc) => doc._id) },
      }).exec();
      return docs
        .filter((doc) => doc.expires_at.getTime() > now.getTime())
        .map((doc) => ({
          messageId: doc.message_id,
          channelId: doc.channel_id,
          replyIds: doc.reply_ids,
        }));
    });
  }
}
