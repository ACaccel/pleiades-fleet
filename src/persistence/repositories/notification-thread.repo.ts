/**
 * `NotificationThreadRepo` — where each relayed notification thread's
 * Discord message lives, in the route guild's database.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';

/** Identifies one thread: the relaying bot, the configured route and the caller's key. */
export interface NotificationThreadId {
  readonly botId: string;
  readonly route: string;
  readonly threadKey: string;
}

export interface NotificationThreadMessage {
  readonly channelId: string;
  readonly messageId: string;
}

export interface NotificationThreadRepo {
  find(
    id: NotificationThreadId,
  ): Promise<Result<NotificationThreadMessage | undefined, DatabaseError>>;
  /** Insert or replace the thread's message and restart its expiry from `updatedAt`. */
  save(
    id: NotificationThreadId,
    message: NotificationThreadMessage,
    updatedAt: Date,
  ): Promise<Result<void, DatabaseError>>;
}

const filterOf = (id: NotificationThreadId) => ({
  bot_id: id.botId,
  route: id.route,
  thread_key: id.threadKey,
});

export class MongoNotificationThreadRepo implements NotificationThreadRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async find(
    id: NotificationThreadId,
  ): Promise<Result<NotificationThreadMessage | undefined, DatabaseError>> {
    return dbResult('MongoNotificationThreadRepo.find', async () => {
      const doc = await this.conn.models.NotificationThread.findOne(filterOf(id))
        .lean<{ channel_id: string; message_id: string }>()
        .exec();
      return doc === null ? undefined : { channelId: doc.channel_id, messageId: doc.message_id };
    });
  }

  public async save(
    id: NotificationThreadId,
    message: NotificationThreadMessage,
    updatedAt: Date,
  ): Promise<Result<void, DatabaseError>> {
    return dbResult('MongoNotificationThreadRepo.save', async () => {
      await this.conn.models.NotificationThread.updateOne(
        filterOf(id),
        {
          $set: {
            channel_id: message.channelId,
            message_id: message.messageId,
            updated_at: updatedAt,
          },
        },
        { upsert: true },
      ).exec();
      return undefined;
    });
  }
}
