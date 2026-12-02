/**
 * `AiUsageRepo` — per-member AI request log for rate limiting.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';

export interface UsageWindow {
  readonly count: number;
  /** The earliest request in the window; it is the next to age out. */
  readonly oldest?: Date;
}

export interface AiUsageRepo {
  record(userId: string, at: Date): Promise<Result<void, DatabaseError>>;
  /** Requests by `userId` at or after `since`. */
  windowSince(userId: string, since: Date): Promise<Result<UsageWindow, DatabaseError>>;
}

export class MongoAiUsageRepo implements AiUsageRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async record(userId: string, at: Date): Promise<Result<void, DatabaseError>> {
    return dbResult('MongoAiUsageRepo.record', async () => {
      await this.conn.models.AiUsage.create({ user_id: userId, at });
      return undefined;
    });
  }

  public async windowSince(
    userId: string,
    since: Date,
  ): Promise<Result<UsageWindow, DatabaseError>> {
    return dbResult('MongoAiUsageRepo.windowSince', async () => {
      const filter = { user_id: userId, at: { $gte: since } };
      const [count, oldest] = await Promise.all([
        this.conn.models.AiUsage.countDocuments(filter).exec(),
        this.conn.models.AiUsage.findOne(filter).sort({ at: 1 }).lean<{ at: Date }>().exec(),
      ]);
      return oldest ? { count, oldest: oldest.at } : { count };
    });
  }
}
