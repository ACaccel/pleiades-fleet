/**
 * `UsageRepo` — per-guild daily usage counters (`usage_daily`) and member
 * activity (`usage_members_daily`), written in batches by the usage recorder
 * and by the log backfill tool.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { UsageKind } from '../schemas/usage.schema';

/** Uses of one feature on one day, added to the stored count. */
export interface UsageCountDelta {
  readonly day: string;
  readonly feature: string;
  readonly kind: UsageKind;
  readonly count: number;
}

/** One member's activity on one day, added to the stored counters. */
export interface MemberUsageDelta {
  readonly day: string;
  readonly member: string;
  readonly messages: number;
  readonly interactions: number;
  /** When the row may be deleted; set when the row is created. */
  readonly expiresAt: Date;
}

/** Outcome of {@link UsageRepo.backfillDaily}. */
export interface UsageBackfillResult {
  /** Rows created or raised to the imported count. */
  readonly written: number;
  /** Days skipped because the live recorder already counted them. */
  readonly skippedDays: readonly string[];
}

export interface UsageRepo {
  /** Add `rows` to `bot`'s daily feature counts in one batch. */
  addDailyCounts(
    bot: string,
    rows: readonly UsageCountDelta[],
  ): Promise<Result<void, DatabaseError>>;
  /** Add `rows` to `bot`'s daily member counters in one batch. */
  addMemberCounts(
    bot: string,
    rows: readonly MemberUsageDelta[],
  ): Promise<Result<void, DatabaseError>>;
  /**
   * Import daily counts from logs. Each row's count becomes the stored count
   * when it is larger, so importing the same logs twice changes nothing. A day
   * that already has rows written live is skipped as a whole: the recorder
   * owns it, and mixing the two would count the same use twice.
   */
  backfillDaily(
    bot: string,
    rows: readonly UsageCountDelta[],
  ): Promise<Result<UsageBackfillResult, DatabaseError>>;
}

const assertCount = (value: number, field: string): void => {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`UsageRepo: ${field} must be a non-negative integer, got ${value}`);
  }
};

export class MongoUsageRepo implements UsageRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async addDailyCounts(
    bot: string,
    rows: readonly UsageCountDelta[],
  ): Promise<Result<void, DatabaseError>> {
    for (const row of rows) assertCount(row.count, 'count');
    return dbResult('MongoUsageRepo.addDailyCounts', async () => {
      if (rows.length === 0) return undefined;
      await this.conn.models.UsageDaily.bulkWrite(
        rows.map((row) => ({
          updateOne: {
            filter: { bot, day: row.day, feature: row.feature },
            update: {
              $inc: { count: row.count },
              $setOnInsert: { kind: row.kind },
              // A day imported from logs before the bot started recording
              // continues live from here on.
              $unset: { source: '' },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      return undefined;
    });
  }

  public async addMemberCounts(
    bot: string,
    rows: readonly MemberUsageDelta[],
  ): Promise<Result<void, DatabaseError>> {
    for (const row of rows) {
      assertCount(row.messages, 'messages');
      assertCount(row.interactions, 'interactions');
    }
    return dbResult('MongoUsageRepo.addMemberCounts', async () => {
      if (rows.length === 0) return undefined;
      await this.conn.models.UsageMemberDaily.bulkWrite(
        rows.map((row) => ({
          updateOne: {
            filter: { bot, day: row.day, member: row.member },
            update: {
              $inc: { messages: row.messages, interactions: row.interactions },
              $setOnInsert: { expires_at: row.expiresAt },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      return undefined;
    });
  }

  public async backfillDaily(
    bot: string,
    rows: readonly UsageCountDelta[],
  ): Promise<Result<UsageBackfillResult, DatabaseError>> {
    for (const row of rows) assertCount(row.count, 'count');
    return dbResult('MongoUsageRepo.backfillDaily', async () => {
      const days = [...new Set(rows.map((row) => row.day))];
      if (days.length === 0) return { written: 0, skippedDays: [] };
      const live = new Set(
        (await this.conn.models.UsageDaily.distinct('day', {
          bot,
          day: { $in: days },
          source: { $exists: false },
        })) as string[],
      );
      const imported = rows.filter((row) => !live.has(row.day) && row.count > 0);
      if (imported.length > 0) {
        const result = await this.conn.models.UsageDaily.bulkWrite(
          imported.map((row) => ({
            updateOne: {
              filter: { bot, day: row.day, feature: row.feature },
              update: {
                $max: { count: row.count },
                $set: { source: 'backfill' },
                $setOnInsert: { kind: row.kind },
              },
              upsert: true,
            },
          })),
          { ordered: false },
        );
        return {
          written: result.upsertedCount + result.modifiedCount,
          skippedDays: [...live].sort(),
        };
      }
      return { written: 0, skippedDays: [...live].sort() };
    });
  }
}
