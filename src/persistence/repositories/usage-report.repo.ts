/**
 * `UsageReportRepo` — read-only usage reports over any guild database, for
 * the operator digest. It works on a driver `Db` handle rather than a
 * {@link GuildConnection}, because the digest reads guilds its own bot does
 * not serve: opening those through the connection manager would register
 * models and build indexes, which writes. Plain `find` and `aggregate` calls
 * never create a database, collection or index; every call carries
 * `maxTimeMS`.
 */
import type { mongo } from 'mongoose';

import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import { dbResult } from '../error-translator';
import type { UsageKind } from '../schemas/usage.schema';
import type { BotPresence } from './bot-presence.repo';

/** Uses of one feature on one day. */
export interface UsageDayCount {
  readonly day: string;
  readonly feature: string;
  readonly kind: UsageKind;
  readonly count: number;
}

/** One member's activity summed over a range of days. */
export interface MemberUsageTotal {
  readonly member: string;
  readonly messages: number;
  readonly interactions: number;
}

export interface UsageReportRepo {
  /** `bot`'s daily feature counts from `fromDay` to `toDay`, inclusive. */
  dailyCounts(
    bot: string,
    fromDay: string,
    toDay: string,
  ): Promise<Result<readonly UsageDayCount[], DatabaseError>>;
  /** Each member's messages and bot uses with `bot`, summed over the days. */
  memberTotals(
    bot: string,
    fromDay: string,
    toDay: string,
  ): Promise<Result<readonly MemberUsageTotal[], DatabaseError>>;
  /**
   * The latest day up to `onOrBefore` on which members used `bot` or sent
   * messages; `undefined` when there is none.
   */
  lastActiveDay(
    bot: string,
    onOrBefore: string,
  ): Promise<Result<string | undefined, DatabaseError>>;
  /** Every bot's presence entry, by bot id; meaningful in the usage hub's database. */
  presence(): Promise<Result<readonly BotPresence[], DatabaseError>>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TIME_MS = 10_000;
const MEMBER_KINDS: readonly UsageKind[] = ['interaction', 'response', 'baseline'];

const assertDay = (day: string): void => {
  if (!DAY.test(day)) throw new TypeError(`UsageReportRepo: not a YYYY-MM-DD day: ${day}`);
};

const asNumber = (value: unknown): number => (typeof value === 'number' ? value : 0);

export class MongoUsageReportRepo implements UsageReportRepo {
  constructor(private readonly db: mongo.Db) {}

  public async dailyCounts(
    bot: string,
    fromDay: string,
    toDay: string,
  ): Promise<Result<readonly UsageDayCount[], DatabaseError>> {
    assertDay(fromDay);
    assertDay(toDay);
    return dbResult('MongoUsageReportRepo.dailyCounts', async () => {
      const docs = await this.db
        .collection('usage_daily')
        .find(
          { bot, day: { $gte: fromDay, $lte: toDay } },
          { projection: { _id: 0, day: 1, feature: 1, kind: 1, count: 1 }, maxTimeMS: MAX_TIME_MS },
        )
        .toArray();
      return docs.map((doc) => ({
        day: String(doc['day']),
        feature: String(doc['feature']),
        kind: doc['kind'] as UsageKind,
        count: asNumber(doc['count']),
      }));
    });
  }

  public async memberTotals(
    bot: string,
    fromDay: string,
    toDay: string,
  ): Promise<Result<readonly MemberUsageTotal[], DatabaseError>> {
    assertDay(fromDay);
    assertDay(toDay);
    return dbResult('MongoUsageReportRepo.memberTotals', async () => {
      const docs = await this.db
        .collection('usage_members_daily')
        .aggregate(
          [
            { $match: { bot, day: { $gte: fromDay, $lte: toDay } } },
            {
              $group: {
                _id: '$member',
                messages: { $sum: '$messages' },
                interactions: { $sum: '$interactions' },
              },
            },
          ],
          { maxTimeMS: MAX_TIME_MS },
        )
        .toArray();
      return docs.map((doc) => ({
        member: String(doc['_id']),
        messages: asNumber(doc['messages']),
        interactions: asNumber(doc['interactions']),
      }));
    });
  }

  public async lastActiveDay(
    bot: string,
    onOrBefore: string,
  ): Promise<Result<string | undefined, DatabaseError>> {
    assertDay(onOrBefore);
    return dbResult('MongoUsageReportRepo.lastActiveDay', async () => {
      const doc = await this.db
        .collection('usage_daily')
        .find(
          { bot, day: { $lte: onOrBefore }, kind: { $in: MEMBER_KINDS }, count: { $gt: 0 } },
          { projection: { _id: 0, day: 1 }, maxTimeMS: MAX_TIME_MS },
        )
        .sort({ bot: 1, day: -1 })
        .limit(1)
        .next();
      return doc === null ? undefined : String(doc['day']);
    });
  }

  public async presence(): Promise<Result<readonly BotPresence[], DatabaseError>> {
    return dbResult('MongoUsageReportRepo.presence', async () => {
      const docs = await this.db
        .collection('ops_bot_presence')
        .find({}, { projection: { _id: 0 }, maxTimeMS: MAX_TIME_MS })
        .sort({ bot: 1 })
        .toArray();
      return docs.map((doc) => ({
        bot: String(doc['bot']),
        ...(typeof doc['key'] === 'string' ? { key: doc['key'] } : {}),
        name: String(doc['name']),
        guilds: (Array.isArray(doc['guilds']) ? (doc['guilds'] as unknown[]) : []).map((entry) => {
          const guild = entry as { id?: unknown; name?: unknown };
          return { id: String(guild.id), name: String(guild.name) };
        }),
        logDirAvailable: doc['logDirAvailable'] === true,
        usageEnabled: doc['usageEnabled'] === true,
        updatedAt: doc['updatedAt'] instanceof Date ? doc['updatedAt'] : new Date(0),
      }));
    });
  }
}
