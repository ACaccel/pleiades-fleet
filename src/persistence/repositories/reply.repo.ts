/**
 * `ReplyRepo` — auto-reply storage, one per guild. Keyword entries are
 * keyed by an exact-match `input`; random entries form the pool of
 * interjections. Entries stored before types existed have no `type` and
 * count as keyword entries.
 */
import type { QueryFilter } from 'mongoose';

import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { ReplyDoc, ReplyType } from '../schemas/reply.schema';

/** A new entry; `input` belongs to keyword entries only. */
export type NewReply =
  | { readonly type: 'keyword'; readonly input: string; readonly reply: string }
  | { readonly type: 'random'; readonly reply: string };

/** Which entries a listing shows; `input` narrows keyword entries to one keyword. */
export type ReplyFilter =
  | { readonly type?: undefined }
  | { readonly type: 'random' }
  | { readonly type: 'keyword'; readonly input?: string };

/** One page of a listing, newest first, and the number of matching entries. */
export interface ReplyPage {
  readonly total: number;
  readonly items: readonly ReplyDoc[];
}

export interface ReplyRepo {
  /** Entries equal to `entry`, to refuse duplicates. */
  findExact(entry: NewReply): Promise<Result<readonly ReplyDoc[], DatabaseError>>;

  /** Keyword entries answering exactly `input`. */
  findByInput(input: string): Promise<Result<readonly ReplyDoc[], DatabaseError>>;

  /** One random entry drawn uniformly, or `undefined` when the pool is empty. */
  sampleRandom(): Promise<Result<ReplyDoc | undefined, DatabaseError>>;

  /** Number of entries in the guild, for the per-guild cap. */
  countAll(): Promise<Result<number, DatabaseError>>;

  /** Number of entries added by `createdBy`, for the per-member cap. */
  countByCreator(createdBy: string): Promise<Result<number, DatabaseError>>;

  /** Distinct keywords, sorted, for autocomplete and keyword filters. */
  listKeywords(): Promise<Result<readonly string[], DatabaseError>>;

  /** Entries matching `filter`, newest first, skipping `skip` and returning at most `limit`. */
  listPage(
    filter: ReplyFilter,
    skip: number,
    limit: number,
  ): Promise<Result<ReplyPage, DatabaseError>>;

  /** Find by Mongoose `_id` rendered as a string; a malformed id finds nothing. */
  findById(id: string): Promise<Result<ReplyDoc | undefined, DatabaseError>>;

  create(entry: NewReply, createdBy: string): Promise<Result<ReplyDoc, DatabaseError>>;

  /** Delete by `_id`; `ok(true)` when a document was removed, `ok(false)` for a malformed id. */
  deleteById(id: string): Promise<Result<boolean, DatabaseError>>;
}

const OBJECT_ID = /^[0-9a-f]{24}$/u;

/** Keyword entries include those stored before types existed. */
const typeQuery = (type: ReplyType): QueryFilter<ReplyDoc> =>
  type === 'random' ? { type: 'random' } : { type: { $ne: 'random' } };

const filterQuery = (filter: ReplyFilter): QueryFilter<ReplyDoc> => {
  if (filter.type === undefined) return {};
  if (filter.type === 'random') return typeQuery('random');
  return filter.input === undefined
    ? typeQuery('keyword')
    : { ...typeQuery('keyword'), input: filter.input };
};

const entryQuery = (entry: NewReply): QueryFilter<ReplyDoc> =>
  entry.type === 'random'
    ? { ...typeQuery('random'), reply: entry.reply }
    : { ...typeQuery('keyword'), input: entry.input, reply: entry.reply };

export class MongoReplyRepo implements ReplyRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async findExact(entry: NewReply): Promise<Result<readonly ReplyDoc[], DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.findExact', input: { type: entry.type } }, () =>
      this.conn.models.Reply.find(entryQuery(entry)).lean<ReplyDoc[]>().exec(),
    );
  }

  public async findByInput(input: string): Promise<Result<readonly ReplyDoc[], DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.findByInput', input: { input } }, () =>
      this.conn.models.Reply.find({ ...typeQuery('keyword'), input })
        .lean<ReplyDoc[]>()
        .exec(),
    );
  }

  public async sampleRandom(): Promise<Result<ReplyDoc | undefined, DatabaseError>> {
    return dbResult('MongoReplyRepo.sampleRandom', async () => {
      const [doc] = await this.conn.models.Reply.aggregate<ReplyDoc>([
        { $match: typeQuery('random') },
        { $sample: { size: 1 } },
      ]).exec();
      return doc;
    });
  }

  public async countAll(): Promise<Result<number, DatabaseError>> {
    return dbResult('MongoReplyRepo.countAll', () =>
      this.conn.models.Reply.countDocuments({}).exec(),
    );
  }

  public async countByCreator(createdBy: string): Promise<Result<number, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoReplyRepo.countByCreator',
        input: { createdBy },
      },
      () => this.conn.models.Reply.countDocuments({ created_by: createdBy }).exec(),
    );
  }

  public async listKeywords(): Promise<Result<readonly string[], DatabaseError>> {
    return dbResult('MongoReplyRepo.listKeywords', async () => {
      const values = await this.conn.models.Reply.distinct('input', typeQuery('keyword')).exec();
      return values.filter((value): value is string => typeof value === 'string').sort();
    });
  }

  public async listPage(
    filter: ReplyFilter,
    skip: number,
    limit: number,
  ): Promise<Result<ReplyPage, DatabaseError>> {
    return dbResult(
      { operation: 'MongoReplyRepo.listPage', input: { type: filter.type ?? 'all' } },
      async () => {
        const query = filterQuery(filter);
        const [total, items] = await Promise.all([
          this.conn.models.Reply.countDocuments(query).exec(),
          this.conn.models.Reply.find(query)
            .sort({ _id: -1 })
            .skip(Math.max(0, skip))
            .limit(Math.max(1, limit))
            .lean<ReplyDoc[]>()
            .exec(),
        ]);
        return { total, items };
      },
    );
  }

  public async findById(id: string): Promise<Result<ReplyDoc | undefined, DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.findById', input: { id } }, async () => {
      if (!OBJECT_ID.test(id)) return undefined;
      const doc = await this.conn.models.Reply.findById(id).lean<ReplyDoc>().exec();
      return doc ?? undefined;
    });
  }

  public async create(
    entry: NewReply,
    createdBy: string,
  ): Promise<Result<ReplyDoc, DatabaseError>> {
    return dbResult(
      { operation: 'MongoReplyRepo.create', input: { type: entry.type } },
      async () => {
        const doc = await this.conn.models.Reply.create({ ...entry, created_by: createdBy });
        return doc.toObject<ReplyDoc>();
      },
    );
  }

  public async deleteById(id: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.deleteById', input: { id } }, async () => {
      if (!OBJECT_ID.test(id)) return false;
      const res = await this.conn.models.Reply.findByIdAndDelete(id).exec();
      return res !== null;
    });
  }
}
