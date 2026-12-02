/**
 * `AnnouncementRepo` — durable state for `/announce` posts.
 *
 * Every state change is a conditional update on `status` (and, for content
 * edits, `revision`), so a timer, a restart recovery and staff actions racing
 * for one post publish it at most once and never overwrite each other.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import { err, ok, type Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { databaseErrorFrom } from '../error-translator';
import type {
  ANNOUNCEMENT_ACCENTS,
  ANNOUNCEMENT_FAILURES,
  ANNOUNCEMENT_STATUSES,
  AnnouncementDoc,
} from '../schemas/announcement.schema';

export type AnnouncementAccent = (typeof ANNOUNCEMENT_ACCENTS)[number];
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];
export type AnnouncementFailure = (typeof ANNOUNCEMENT_FAILURES)[number];

interface AnnouncementImage {
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

export interface Announcement {
  readonly id: string;
  readonly botId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly authorId: string;
  readonly title: string | null;
  readonly body: string;
  readonly roleId: string | null;
  readonly accent: AnnouncementAccent;
  readonly showAuthor: boolean;
  readonly image: AnnouncementImage | null;
  /** The stored image bytes; only a claim loads them. */
  readonly imageData?: Buffer;
  readonly status: AnnouncementStatus;
  readonly publishAt: number;
  /** The card message. */
  readonly messageId: string | null;
  /** The plain-text line that pings the role; absent without a role and on older posts. */
  readonly lineMessageId?: string;
  readonly publishedAt?: number;
  readonly publishedBy?: string;
  readonly failure?: AnnouncementFailure;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NewAnnouncement {
  readonly id: string;
  readonly botId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly authorId: string;
  readonly title: string | null;
  readonly body: string;
  readonly roleId: string | null;
  readonly accent: AnnouncementAccent;
  readonly showAuthor: boolean;
  readonly image: (AnnouncementImage & { readonly data: Buffer }) | null;
  readonly publishAt: number;
  readonly createdAt: number;
}

/** What a successful publish records. */
export interface AnnouncementPublication {
  /** The card message. */
  readonly messageId: string;
  /** The plain-text line sent before the card, when the post has a role. */
  readonly lineMessageId?: string;
  readonly publishedBy: string;
  readonly at: number;
}

/** Fields a content edit may change; absent fields keep their value. */
export interface AnnouncementPatch {
  readonly channelId?: string;
  readonly title?: string | null;
  readonly body?: string;
  readonly roleId?: string | null;
  readonly publishAt?: number;
}

/** Published, cancelled and deleted posts are purged this long after they end. */
export const ANNOUNCEMENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** Failed and missed posts stay listed for staff this long, then are purged. */
export const ANNOUNCEMENT_ATTENTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Statuses whose content, time and cancellation staff may still change. */
const PENDING: readonly AnnouncementStatus[] = ['scheduled', 'failed', 'missed'];
const WITHOUT_BYTES = { 'image.data': 0 } as const;

export interface AnnouncementRepo {
  create(input: NewAnnouncement, now: number): Promise<Result<Announcement, DatabaseError>>;
  /** One post without its image bytes. */
  find(botId: string, id: string): Promise<Result<Announcement | undefined, DatabaseError>>;
  /** Scheduled posts of this bot, for restart recovery. */
  listScheduled(botId: string): Promise<Result<readonly Announcement[], DatabaseError>>;
  /** Unpublished posts needing attention plus those published since `publishedSince`. */
  listForManage(
    botId: string,
    publishedSince: number,
  ): Promise<Result<readonly Announcement[], DatabaseError>>;
  /** Atomically move a scheduled post to `publishing`; `undefined` when another caller won. */
  claim(
    botId: string,
    id: string,
    processId: string,
    now: number,
  ): Promise<Result<Announcement | undefined, DatabaseError>>;
  markPublished(
    botId: string,
    id: string,
    processId: string,
    published: AnnouncementPublication,
  ): Promise<Result<boolean, DatabaseError>>;
  markFailed(
    botId: string,
    id: string,
    processId: string,
    failure: AnnouncementFailure,
    now: number,
  ): Promise<Result<boolean, DatabaseError>>;
  /** A scheduled post the bot was down for too long to publish late. */
  markMissed(botId: string, id: string, now: number): Promise<Result<boolean, DatabaseError>>;
  /**
   * Fail posts another process claimed but never settled. Whether that
   * process posted before stopping is unknown, so they are not retried.
   */
  failInterrupted(
    botId: string,
    processId: string,
    now: number,
  ): Promise<Result<number, DatabaseError>>;
  /** Apply `patch` when the post is still in `statuses` at `revision`. */
  updateContent(
    botId: string,
    id: string,
    revision: number,
    statuses: readonly AnnouncementStatus[],
    patch: AnnouncementPatch,
    now: number,
  ): Promise<Result<Announcement | undefined, DatabaseError>>;
  /** Schedule a pending post (scheduled, failed or missed) for `publishAt`. */
  reschedule(
    botId: string,
    id: string,
    publishAt: number,
    now: number,
  ): Promise<Result<Announcement | undefined, DatabaseError>>;
  /** Cancel a pending post and drop its image bytes. */
  cancel(botId: string, id: string, now: number): Promise<Result<boolean, DatabaseError>>;
  /** Record that a published post's message was deleted. */
  markDeleted(botId: string, id: string, now: number): Promise<Result<boolean, DatabaseError>>;
}

/** Lean reads return image bytes as a BSON `Binary`; writes take a `Buffer`. */
const bytesOf = (value: unknown): Buffer | undefined => {
  if (Buffer.isBuffer(value)) return value;
  if (value !== null && typeof value === 'object' && 'buffer' in value) {
    const inner = (value as { buffer: unknown }).buffer;
    if (inner instanceof Uint8Array) return Buffer.from(inner);
  }
  return undefined;
};

const announcementFromDoc = (doc: AnnouncementDoc): Announcement => {
  const data = doc.image ? bytesOf(doc.image.data) : undefined;
  return {
    id: doc._id,
    botId: doc.bot_id,
    guildId: doc.guild_id,
    channelId: doc.channel_id,
    authorId: doc.author_id,
    title: doc.title ?? null,
    body: doc.body,
    roleId: doc.role_id ?? null,
    accent: doc.accent,
    showAuthor: doc.show_author,
    image: doc.image
      ? { name: doc.image.name, contentType: doc.image.content_type, size: doc.image.size }
      : null,
    ...(data === undefined ? {} : { imageData: data }),
    status: doc.status,
    publishAt: doc.publish_at,
    messageId: doc.message_id ?? null,
    ...(doc.line_message_id ? { lineMessageId: doc.line_message_id } : {}),
    ...(doc.published_at === undefined ? {} : { publishedAt: doc.published_at }),
    ...(doc.published_by === undefined ? {} : { publishedBy: doc.published_by }),
    ...(doc.failure === undefined ? {} : { failure: doc.failure }),
    revision: doc.revision,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
  };
};

const purgeAfter = (now: number, retention: number): Date => new Date(now + retention);

export class MongoAnnouncementRepo implements AnnouncementRepo {
  constructor(private readonly conn: GuildConnection) {}

  private get model(): GuildConnection['models']['Announcement'] {
    return this.conn.models.Announcement;
  }

  public async create(
    input: NewAnnouncement,
    now: number,
  ): Promise<Result<Announcement, DatabaseError>> {
    return this.execute('create', async () => {
      await this.model.create({
        _id: input.id,
        bot_id: input.botId,
        guild_id: input.guildId,
        channel_id: input.channelId,
        author_id: input.authorId,
        title: input.title,
        body: input.body,
        role_id: input.roleId,
        accent: input.accent,
        show_author: input.showAuthor,
        image: input.image
          ? {
              name: input.image.name,
              content_type: input.image.contentType,
              size: input.image.size,
              data: input.image.data,
            }
          : null,
        status: 'scheduled',
        publish_at: input.publishAt,
        message_id: null,
        revision: 0,
        created_at: input.createdAt,
        updated_at: now,
        purge_at: purgeAfter(input.publishAt, ANNOUNCEMENT_RETENTION_MS),
      });
      const { image, ...rest } = input;
      return {
        ...rest,
        image: image
          ? { name: image.name, contentType: image.contentType, size: image.size }
          : null,
        status: 'scheduled',
        messageId: null,
        revision: 0,
        updatedAt: now,
      };
    });
  }

  public async find(
    botId: string,
    id: string,
  ): Promise<Result<Announcement | undefined, DatabaseError>> {
    return this.execute('find', async () => {
      const doc = await this.model
        .findOne({ _id: id, bot_id: botId }, WITHOUT_BYTES)
        .lean<AnnouncementDoc>()
        .exec();
      return doc ? announcementFromDoc(doc) : undefined;
    });
  }

  public async listScheduled(
    botId: string,
  ): Promise<Result<readonly Announcement[], DatabaseError>> {
    return this.execute('listScheduled', async () => {
      const docs = await this.model
        .find({ bot_id: botId, status: 'scheduled' }, WITHOUT_BYTES)
        .sort({ publish_at: 1 })
        .lean<AnnouncementDoc[]>()
        .exec();
      return docs.map(announcementFromDoc);
    });
  }

  public async listForManage(
    botId: string,
    publishedSince: number,
  ): Promise<Result<readonly Announcement[], DatabaseError>> {
    return this.execute('listForManage', async () => {
      const docs = await this.model
        .find(
          {
            bot_id: botId,
            $or: [
              { status: { $in: [...PENDING, 'publishing'] } },
              { status: 'published', published_at: { $gte: publishedSince } },
            ],
          },
          WITHOUT_BYTES,
        )
        .lean<AnnouncementDoc[]>()
        .exec();
      return docs.map(announcementFromDoc);
    });
  }

  public async claim(
    botId: string,
    id: string,
    processId: string,
    now: number,
  ): Promise<Result<Announcement | undefined, DatabaseError>> {
    return this.execute('claim', async () => {
      const doc = await this.model
        .findOneAndUpdate(
          { _id: id, bot_id: botId, status: 'scheduled' },
          { $set: { status: 'publishing', claimed_by: processId, updated_at: now } },
          { returnDocument: 'after', runValidators: true },
        )
        .lean<AnnouncementDoc>()
        .exec();
      return doc ? announcementFromDoc(doc) : undefined;
    });
  }

  public async markPublished(
    botId: string,
    id: string,
    processId: string,
    published: AnnouncementPublication,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('markPublished', async () => {
      const result = await this.model
        .updateOne(
          { _id: id, bot_id: botId, status: 'publishing', claimed_by: processId },
          {
            $set: {
              status: 'published',
              message_id: published.messageId,
              ...(published.lineMessageId === undefined
                ? {}
                : { line_message_id: published.lineMessageId }),
              published_at: published.at,
              published_by: published.publishedBy,
              updated_at: published.at,
              purge_at: purgeAfter(published.at, ANNOUNCEMENT_RETENTION_MS),
            },
            $unset: { claimed_by: '', failure: '', 'image.data': '' },
          },
          { runValidators: true },
        )
        .exec();
      return result.modifiedCount > 0;
    });
  }

  public async markFailed(
    botId: string,
    id: string,
    processId: string,
    failure: AnnouncementFailure,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('markFailed', async () => {
      const result = await this.model
        .updateOne(
          { _id: id, bot_id: botId, status: 'publishing', claimed_by: processId },
          {
            $set: {
              status: 'failed',
              failure,
              updated_at: now,
              purge_at: purgeAfter(now, ANNOUNCEMENT_ATTENTION_RETENTION_MS),
            },
            $unset: { claimed_by: '' },
          },
          { runValidators: true },
        )
        .exec();
      return result.modifiedCount > 0;
    });
  }

  public async markMissed(
    botId: string,
    id: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('markMissed', async () => {
      const result = await this.model
        .updateOne(
          { _id: id, bot_id: botId, status: 'scheduled' },
          {
            $set: {
              status: 'missed',
              updated_at: now,
              purge_at: purgeAfter(now, ANNOUNCEMENT_ATTENTION_RETENTION_MS),
            },
          },
          { runValidators: true },
        )
        .exec();
      return result.modifiedCount > 0;
    });
  }

  public async failInterrupted(
    botId: string,
    processId: string,
    now: number,
  ): Promise<Result<number, DatabaseError>> {
    return this.execute('failInterrupted', async () => {
      const result = await this.model
        .updateMany(
          { bot_id: botId, status: 'publishing', claimed_by: { $ne: processId } },
          {
            $set: {
              status: 'failed',
              failure: 'interrupted',
              updated_at: now,
              purge_at: purgeAfter(now, ANNOUNCEMENT_ATTENTION_RETENTION_MS),
            },
            $unset: { claimed_by: '' },
          },
          { runValidators: true },
        )
        .exec();
      return result.modifiedCount;
    });
  }

  public async updateContent(
    botId: string,
    id: string,
    revision: number,
    statuses: readonly AnnouncementStatus[],
    patch: AnnouncementPatch,
    now: number,
  ): Promise<Result<Announcement | undefined, DatabaseError>> {
    return this.execute('updateContent', async () => {
      const set: Record<string, unknown> = { updated_at: now };
      if (patch.channelId !== undefined) set.channel_id = patch.channelId;
      if (patch.title !== undefined) set.title = patch.title;
      if (patch.body !== undefined) set.body = patch.body;
      if (patch.roleId !== undefined) set.role_id = patch.roleId;
      if (patch.publishAt !== undefined) set.publish_at = patch.publishAt;
      const doc = await this.model
        .findOneAndUpdate(
          { _id: id, bot_id: botId, revision, status: { $in: [...statuses] } },
          { $set: set, $inc: { revision: 1 } },
          { returnDocument: 'after', runValidators: true, projection: WITHOUT_BYTES },
        )
        .lean<AnnouncementDoc>()
        .exec();
      return doc ? announcementFromDoc(doc) : undefined;
    });
  }

  public async reschedule(
    botId: string,
    id: string,
    publishAt: number,
    now: number,
  ): Promise<Result<Announcement | undefined, DatabaseError>> {
    return this.execute('reschedule', async () => {
      const doc = await this.model
        .findOneAndUpdate(
          { _id: id, bot_id: botId, status: { $in: [...PENDING] } },
          {
            $set: {
              status: 'scheduled',
              publish_at: publishAt,
              updated_at: now,
              purge_at: purgeAfter(publishAt, ANNOUNCEMENT_RETENTION_MS),
            },
            $unset: { failure: '' },
            $inc: { revision: 1 },
          },
          { returnDocument: 'after', runValidators: true, projection: WITHOUT_BYTES },
        )
        .lean<AnnouncementDoc>()
        .exec();
      return doc ? announcementFromDoc(doc) : undefined;
    });
  }

  public async cancel(
    botId: string,
    id: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('cancel', async () => {
      const result = await this.model
        .updateOne(
          { _id: id, bot_id: botId, status: { $in: [...PENDING] } },
          {
            $set: {
              status: 'cancelled',
              updated_at: now,
              purge_at: purgeAfter(now, ANNOUNCEMENT_RETENTION_MS),
            },
            $unset: { 'image.data': '', failure: '' },
            $inc: { revision: 1 },
          },
          { runValidators: true },
        )
        .exec();
      return result.modifiedCount > 0;
    });
  }

  public async markDeleted(
    botId: string,
    id: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('markDeleted', async () => {
      const result = await this.model
        .updateOne(
          { _id: id, bot_id: botId, status: 'published' },
          {
            $set: {
              status: 'deleted',
              updated_at: now,
              purge_at: purgeAfter(now, ANNOUNCEMENT_RETENTION_MS),
            },
            $inc: { revision: 1 },
          },
          { runValidators: true },
        )
        .exec();
      return result.modifiedCount > 0;
    });
  }

  private async execute<T>(
    operation: string,
    task: () => Promise<T>,
  ): Promise<Result<T, DatabaseError>> {
    try {
      return ok(await task());
    } catch (raw: unknown) {
      return err(databaseErrorFrom(raw, { operation: `MongoAnnouncementRepo.${operation}` }));
    }
  }
}
