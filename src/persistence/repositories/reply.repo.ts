/**
 * `ReplyRepo` — auto-reply pair storage. One per guild; pairs are
 * keyed by an exact-match `input` and produce a `reply` string.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { ReplyDoc } from '../schemas/reply.schema';

export interface ReplyRepo {
  /** Exact-pair existence check (used by add_reply to dedupe). */
  findExactPair(input: string, reply: string): Promise<Result<readonly ReplyDoc[], DatabaseError>>;

  findByInput(input: string): Promise<Result<readonly ReplyDoc[], DatabaseError>>;

  /** Number of pairs in the guild, for the per-guild cap. */
  countAll(): Promise<Result<number, DatabaseError>>;

  /** Number of pairs added by `createdBy`, for the per-member cap. */
  countByCreator(createdBy: string): Promise<Result<number, DatabaseError>>;

  /** Every pair in the guild, for the keyword overview. */
  listAll(): Promise<Result<readonly ReplyDoc[], DatabaseError>>;

  /** Find by Mongoose `_id` rendered as a string (delete_reply SSM). */
  findById(id: string): Promise<Result<ReplyDoc | undefined, DatabaseError>>;

  create(input: string, reply: string, createdBy: string): Promise<Result<ReplyDoc, DatabaseError>>;

  /** Delete by `_id`; `ok(true)` when a document was removed. */
  deleteById(id: string): Promise<Result<boolean, DatabaseError>>;
}

export class MongoReplyRepo implements ReplyRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async findExactPair(
    input: string,
    reply: string,
  ): Promise<Result<readonly ReplyDoc[], DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.findExactPair', input: { input } }, () =>
      this.conn.models.Reply.find({ input, reply }).lean<ReplyDoc[]>().exec(),
    );
  }

  public async findByInput(input: string): Promise<Result<readonly ReplyDoc[], DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.findByInput', input: { input } }, () =>
      this.conn.models.Reply.find({ input }).lean<ReplyDoc[]>().exec(),
    );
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

  public async listAll(): Promise<Result<readonly ReplyDoc[], DatabaseError>> {
    return dbResult('MongoReplyRepo.listAll', () =>
      this.conn.models.Reply.find({}).lean<ReplyDoc[]>().exec(),
    );
  }

  public async findById(id: string): Promise<Result<ReplyDoc | undefined, DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.findById', input: { id } }, async () => {
      const doc = await this.conn.models.Reply.findById(id).lean<ReplyDoc>().exec();
      return doc ?? undefined;
    });
  }

  public async create(
    input: string,
    reply: string,
    createdBy: string,
  ): Promise<Result<ReplyDoc, DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.create', input: { input } }, async () => {
      const doc = await this.conn.models.Reply.create({ input, reply, created_by: createdBy });
      return doc.toObject<ReplyDoc>();
    });
  }

  public async deleteById(id: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult({ operation: 'MongoReplyRepo.deleteById', input: { id } }, async () => {
      const res = await this.conn.models.Reply.findByIdAndDelete(id).exec();
      return res !== null;
    });
  }
}
