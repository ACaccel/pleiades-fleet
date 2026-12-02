/**
 * `ActivityRepo` — sign-up activity state, one collection per guild.
 *
 * Joining is a single conditional update so concurrent clicks cannot
 * exceed the capacity or add a member twice.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { ActivityDoc } from '../schemas/activity.schema';

export interface ActivityInput {
  readonly activity_id: string;
  readonly message_id: string;
  readonly channel_id: string;
  readonly title: string;
  readonly description: string;
  readonly creator_id: string;
  readonly role_id?: string;
  readonly capacity?: number;
  readonly starts_at?: number;
  readonly expired_at: number;
}

export interface AttendanceRecord {
  readonly at: number;
  readonly present: readonly string[];
  readonly total: number;
}

export interface ActivityRepo {
  listAll(): Promise<Result<readonly ActivityDoc[], DatabaseError>>;
  findByActivityId(activity_id: string): Promise<Result<ActivityDoc | undefined, DatabaseError>>;
  create(input: ActivityInput): Promise<Result<ActivityDoc, DatabaseError>>;
  /**
   * Add `userId` while the activity is open and has room; `ok(false)` when not added.
   * One conditional update, so concurrent clicks cannot exceed the capacity or
   * count a member twice.
   */
  join(activity_id: string, userId: string): Promise<Result<boolean, DatabaseError>>;
  /** Remove `userId` while the activity is open; `ok(false)` when not removed. */
  leave(activity_id: string, userId: string): Promise<Result<boolean, DatabaseError>>;
  /**
   * Move an activity from one of `from` to `status`, scheduling its purge.
   * `ok(false)` when it was not in one of those states.
   */
  finish(
    activity_id: string,
    from: readonly ('open' | 'closed')[],
    status: 'closed' | 'cancelled',
    purgeAt: Date,
  ): Promise<Result<boolean, DatabaseError>>;
  markStartNotified(activity_id: string): Promise<Result<boolean, DatabaseError>>;
  addAttendance(
    activity_id: string,
    record: AttendanceRecord,
  ): Promise<Result<boolean, DatabaseError>>;
}

export class MongoActivityRepo implements ActivityRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async listAll(): Promise<Result<readonly ActivityDoc[], DatabaseError>> {
    return dbResult('MongoActivityRepo.listAll', () =>
      this.conn.models.Activity.find({}).lean<ActivityDoc[]>().exec(),
    );
  }

  public async findByActivityId(
    activity_id: string,
  ): Promise<Result<ActivityDoc | undefined, DatabaseError>> {
    return dbResult(
      { operation: 'MongoActivityRepo.findByActivityId', input: { activity_id } },
      async () => {
        const doc = await this.conn.models.Activity.findOne({ activity_id })
          .lean<ActivityDoc>()
          .exec();
        return doc ?? undefined;
      },
    );
  }

  public async create(input: ActivityInput): Promise<Result<ActivityDoc, DatabaseError>> {
    return dbResult(
      { operation: 'MongoActivityRepo.create', input: { activity_id: input.activity_id } },
      async () => {
        const doc = await this.conn.models.Activity.create({ ...input, participants: [] });
        return doc.toObject<ActivityDoc>();
      },
    );
  }

  public async join(activity_id: string, userId: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult({ operation: 'MongoActivityRepo.join', input: { activity_id } }, async () => {
      const res = await this.conn.models.Activity.updateOne(
        {
          activity_id,
          status: 'open',
          participants: { $ne: userId },
          $or: [
            { capacity: { $exists: false } },
            { capacity: null },
            { $expr: { $lt: [{ $size: '$participants' }, '$capacity'] } },
          ],
        },
        { $addToSet: { participants: userId } },
      ).exec();
      return res.modifiedCount > 0;
    });
  }

  public async leave(activity_id: string, userId: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult({ operation: 'MongoActivityRepo.leave', input: { activity_id } }, async () => {
      const res = await this.conn.models.Activity.updateOne(
        { activity_id, status: 'open', participants: userId },
        { $pull: { participants: userId } },
      ).exec();
      return res.modifiedCount > 0;
    });
  }

  public async finish(
    activity_id: string,
    from: readonly ('open' | 'closed')[],
    status: 'closed' | 'cancelled',
    purgeAt: Date,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult({ operation: 'MongoActivityRepo.finish', input: { activity_id } }, async () => {
      // Legacy rows have no `status`; they count as open.
      const states = from.includes('open') ? [...from, null] : [...from];
      const res = await this.conn.models.Activity.updateOne(
        { activity_id, status: { $in: states } },
        { $set: { status, purge_at: purgeAt } },
      ).exec();
      return res.modifiedCount > 0;
    });
  }

  public async markStartNotified(activity_id: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      { operation: 'MongoActivityRepo.markStartNotified', input: { activity_id } },
      async () => {
        const res = await this.conn.models.Activity.updateOne(
          { activity_id, start_notified: { $ne: true } },
          { $set: { start_notified: true } },
        ).exec();
        return res.modifiedCount > 0;
      },
    );
  }

  public async addAttendance(
    activity_id: string,
    record: AttendanceRecord,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      { operation: 'MongoActivityRepo.addAttendance', input: { activity_id } },
      async () => {
        const res = await this.conn.models.Activity.updateOne(
          { activity_id },
          { $push: { attendance: { ...record, present: [...record.present] } } },
        ).exec();
        return res.modifiedCount > 0;
      },
    );
  }
}
