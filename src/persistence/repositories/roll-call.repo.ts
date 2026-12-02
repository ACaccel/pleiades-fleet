/**
 * `RollCallRepo` — roll-call state, one collection per guild.
 *
 * Check-in and close are conditional updates, so a late click or a
 * double close changes nothing.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { RollCallDoc } from '../schemas/roll-call.schema';

export interface RollCallInput {
  readonly message_id: string;
  readonly line_message_id?: string;
  readonly channel_id: string;
  readonly creator_id: string;
  readonly persona: string;
  readonly targets: readonly string[];
  readonly activity_id?: string;
  readonly deadline?: number;
}

export interface RollCallRepo {
  create(input: RollCallInput): Promise<Result<RollCallDoc, DatabaseError>>;
  findByMessageId(message_id: string): Promise<Result<RollCallDoc | undefined, DatabaseError>>;
  listOpen(): Promise<Result<readonly RollCallDoc[], DatabaseError>>;
  /**
   * Mark `userId` present while open and called; `ok(false)` when nothing changed.
   * One conditional update, so concurrent clicks cannot count a member twice.
   */
  checkIn(message_id: string, userId: string): Promise<Result<boolean, DatabaseError>>;
  /** Close an open roll call; `ok(false)` when it was already closed or absent. */
  close(message_id: string, purgeAt: Date): Promise<Result<boolean, DatabaseError>>;
}

export class MongoRollCallRepo implements RollCallRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async create(input: RollCallInput): Promise<Result<RollCallDoc, DatabaseError>> {
    return dbResult('MongoRollCallRepo.create', async () => {
      const doc = await this.conn.models.RollCall.create({
        ...input,
        targets: [...input.targets],
        present: [],
        closed: false,
      });
      return doc.toObject<RollCallDoc>();
    });
  }

  public async findByMessageId(
    message_id: string,
  ): Promise<Result<RollCallDoc | undefined, DatabaseError>> {
    return dbResult('MongoRollCallRepo.findByMessageId', async () => {
      const doc = await this.conn.models.RollCall.findOne({ message_id })
        .lean<RollCallDoc>()
        .exec();
      return doc ?? undefined;
    });
  }

  public async listOpen(): Promise<Result<readonly RollCallDoc[], DatabaseError>> {
    return dbResult('MongoRollCallRepo.listOpen', () =>
      this.conn.models.RollCall.find({ closed: false }).lean<RollCallDoc[]>().exec(),
    );
  }

  public async checkIn(
    message_id: string,
    userId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult('MongoRollCallRepo.checkIn', async () => {
      const res = await this.conn.models.RollCall.updateOne(
        { message_id, closed: false, targets: userId, present: { $ne: userId } },
        { $addToSet: { present: userId } },
      ).exec();
      return res.modifiedCount > 0;
    });
  }

  public async close(message_id: string, purgeAt: Date): Promise<Result<boolean, DatabaseError>> {
    return dbResult('MongoRollCallRepo.close', async () => {
      const res = await this.conn.models.RollCall.updateOne(
        { message_id, closed: false },
        { $set: { closed: true, purge_at: purgeAt } },
      ).exec();
      return res.modifiedCount > 0;
    });
  }
}
