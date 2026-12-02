/**
 * `GiveawayRepo` — persistent state for the giveaway feature.
 *
 * Documents are keyed by the announcement Discord `message_id`. The
 * scheduler reads pending giveaways on boot, the announcement creates
 * one, the entry button adds and removes participants with conditional
 * updates, and the schedule callback (or a manual cancel) deletes it.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { GiveawayDoc } from '../schemas/giveaway.schema';

/** Insertion shape — the schema fields without the Mongoose `_id`. */
export interface GiveawayInput {
  readonly winner_num: number;
  readonly prize: string;
  readonly description?: string;
  readonly end_time: number;
  readonly channel_id: string;
  readonly prize_owner_id: string;
  readonly participants: readonly string[];
  readonly message_id: string;
}

export interface GiveawayRepo {
  /** Every giveaway in this guild, used for boot-time job rebuild. */
  listAll(): Promise<Result<readonly GiveawayDoc[], DatabaseError>>;
  /** Look up by announcement message id; `ok(undefined)` when absent. */
  findByMessageId(message_id: string): Promise<Result<GiveawayDoc | undefined, DatabaseError>>;
  create(input: GiveawayInput): Promise<Result<GiveawayDoc, DatabaseError>>;
  /** Delete by announcement message id; `ok(true)` when a doc was removed. */
  deleteByMessageId(message_id: string): Promise<Result<boolean, DatabaseError>>;
  /**
   * Enter `userId`; `ok(false)` when already entered or the giveaway is gone.
   * Entering and withdrawing are single conditional updates, so concurrent
   * button presses cannot count a member twice or lose a change.
   */
  addParticipant(message_id: string, userId: string): Promise<Result<boolean, DatabaseError>>;
  /** Withdraw `userId`; `ok(false)` when not entered or the giveaway is gone. */
  removeParticipant(message_id: string, userId: string): Promise<Result<boolean, DatabaseError>>;
}

export class MongoGiveawayRepo implements GiveawayRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async listAll(): Promise<Result<readonly GiveawayDoc[], DatabaseError>> {
    return dbResult('MongoGiveawayRepo.listAll', () =>
      this.conn.models.Giveaway.find({}).lean<GiveawayDoc[]>().exec(),
    );
  }

  public async findByMessageId(
    message_id: string,
  ): Promise<Result<GiveawayDoc | undefined, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoGiveawayRepo.findByMessageId',
        input: { message_id },
      },
      async () => {
        const doc = await this.conn.models.Giveaway.findOne({ message_id })
          .lean<GiveawayDoc>()
          .exec();
        return doc ?? undefined;
      },
    );
  }

  public async create(input: GiveawayInput): Promise<Result<GiveawayDoc, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoGiveawayRepo.create',
        input: { message_id: input.message_id },
      },
      async () => {
        const created = await this.conn.models.Giveaway.create({
          ...input,
          participants: [...input.participants],
        });
        return created.toObject<GiveawayDoc>();
      },
    );
  }

  public async deleteByMessageId(message_id: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoGiveawayRepo.deleteByMessageId',
        input: { message_id },
      },
      async () => {
        const res = await this.conn.models.Giveaway.deleteOne({ message_id }).exec();
        return res.deletedCount > 0;
      },
    );
  }

  public async addParticipant(
    message_id: string,
    userId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoGiveawayRepo.addParticipant',
        input: { message_id },
      },
      async () => {
        const res = await this.conn.models.Giveaway.updateOne(
          { message_id, participants: { $ne: userId } },
          { $addToSet: { participants: userId } },
        ).exec();
        return res.modifiedCount > 0;
      },
    );
  }

  public async removeParticipant(
    message_id: string,
    userId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoGiveawayRepo.removeParticipant',
        input: { message_id },
      },
      async () => {
        const res = await this.conn.models.Giveaway.updateOne(
          { message_id, participants: userId },
          { $pull: { participants: userId } },
        ).exec();
        return res.modifiedCount > 0;
      },
    );
  }
}
