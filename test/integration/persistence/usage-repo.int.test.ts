/**
 * `MongoUsageRepo` and `MongoBotPresenceRepo`: batched counters add up per
 * bot, member rows expire, a log import is idempotent and never overlaps live
 * days, and the presence registry keeps one entry per bot.
 */
import type { Connection } from 'mongoose';
import { describe, expect, it } from 'vitest';

import { asGuildId } from '../../../src/core/ids';
import { isErr, unwrap } from '../../../src/core/result';
import type { GuildConnection } from '../../../src/persistence/connection';
import { MongoBotPresenceRepo } from '../../../src/persistence/repositories/bot-presence.repo';
import { MongoUsageRepo } from '../../../src/persistence/repositories/usage.repo';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999990');
const open = (connection: Connection): Promise<GuildConnection> =>
  new StaticConnectionManager(connection).getConnection(guildId);

const DAY = '2026-12-07';
const expiresAt = new Date(Date.UTC(2027, 11, 7, 16));

const dailyRows = async (conn: GuildConnection) =>
  conn.models.UsageDaily.find({}, { _id: 0, __v: 0 }).sort({ bot: 1, day: 1, feature: 1 }).lean();

describe('MongoUsageRepo (integration)', () => {
  it('adds daily counts per bot and feature across batches', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await open(connection);
      const repo = new MongoUsageRepo(conn);
      const talk = { day: DAY, feature: 'cmd:/talk', kind: 'interaction' as const, count: 2 };
      unwrap(await repo.addDailyCounts('bot-a', [talk]));
      unwrap(await repo.addDailyCounts('bot-a', [{ ...talk, count: 3 }]));
      unwrap(await repo.addDailyCounts('bot-b', [talk]));
      unwrap(await repo.addDailyCounts('bot-a', []));
      expect(await dailyRows(conn)).toEqual([
        { bot: 'bot-a', day: DAY, feature: 'cmd:/talk', kind: 'interaction', count: 5 },
        { bot: 'bot-b', day: DAY, feature: 'cmd:/talk', kind: 'interaction', count: 2 },
      ]);
    });
  });

  it('adds member counters and keeps the first expiry', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await open(connection);
      const repo = new MongoUsageRepo(conn);
      const row = { day: DAY, member: 'u1', messages: 2, interactions: 1, expiresAt };
      unwrap(await repo.addMemberCounts('bot-a', [row]));
      unwrap(
        await repo.addMemberCounts('bot-a', [
          { ...row, messages: 1, interactions: 0, expiresAt: new Date(0) },
        ]),
      );
      const stored = await conn.models.UsageMemberDaily.find({}, { _id: 0, __v: 0 }).lean();
      expect(stored).toEqual([
        {
          bot: 'bot-a',
          day: DAY,
          member: 'u1',
          messages: 3,
          interactions: 1,
          expires_at: expiresAt,
        },
      ]);
      const indexes = await conn.models.UsageMemberDaily.collection.indexes();
      expect(indexes.find((index) => index.key['expires_at'] === 1)?.expireAfterSeconds).toBe(0);
    });
  });

  it('rejects negative or fractional counts before touching the database', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoUsageRepo(await open(connection));
      const bad = { day: DAY, feature: 'cmd:/talk', kind: 'interaction' as const, count: -1 };
      await expect(repo.addDailyCounts('bot-a', [bad])).rejects.toThrow(TypeError);
      await expect(
        repo.addMemberCounts('bot-a', [
          { day: DAY, member: 'u1', messages: 0.5, interactions: 0, expiresAt },
        ]),
      ).rejects.toThrow(TypeError);
    });
  });

  it('imports log counts idempotently and skips days recorded live', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await open(connection);
      const repo = new MongoUsageRepo(conn);
      unwrap(
        await repo.addDailyCounts('bot-a', [
          { day: '2026-12-08', feature: 'cmd:/talk', kind: 'interaction', count: 1 },
        ]),
      );
      const rows = [
        { day: DAY, feature: 'cmd:/talk', kind: 'interaction' as const, count: 4 },
        { day: DAY, feature: 'ctx:Get avatar', kind: 'interaction' as const, count: 1 },
        { day: '2026-12-08', feature: 'cmd:/talk', kind: 'interaction' as const, count: 9 },
      ];
      expect(unwrap(await repo.backfillDaily('bot-a', rows))).toEqual({
        written: 2,
        skippedDays: ['2026-12-08'],
      });
      expect(unwrap(await repo.backfillDaily('bot-a', rows))).toEqual({
        written: 0,
        skippedDays: ['2026-12-08'],
      });
      // A longer log for the same day raises the count; a shorter one does not lower it.
      unwrap(await repo.backfillDaily('bot-a', [{ ...rows[0]!, count: 6 }]));
      unwrap(await repo.backfillDaily('bot-a', [{ ...rows[0]!, count: 2 }]));
      expect(await dailyRows(conn)).toEqual([
        {
          bot: 'bot-a',
          day: DAY,
          feature: 'cmd:/talk',
          kind: 'interaction',
          count: 6,
          source: 'backfill',
        },
        {
          bot: 'bot-a',
          day: DAY,
          feature: 'ctx:Get avatar',
          kind: 'interaction',
          count: 1,
          source: 'backfill',
        },
        { bot: 'bot-a', day: '2026-12-08', feature: 'cmd:/talk', kind: 'interaction', count: 1 },
      ]);
      expect(unwrap(await repo.backfillDaily('bot-a', []))).toEqual({
        written: 0,
        skippedDays: [],
      });
    });
  });

  it('continues an imported day live, which later imports then skip', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await open(connection);
      const repo = new MongoUsageRepo(conn);
      const row = { day: DAY, feature: 'cmd:/talk', kind: 'interaction' as const, count: 4 };
      unwrap(await repo.backfillDaily('bot-a', [row]));
      unwrap(await repo.addDailyCounts('bot-a', [{ ...row, count: 1 }]));
      expect(await dailyRows(conn)).toEqual([
        { bot: 'bot-a', day: DAY, feature: 'cmd:/talk', kind: 'interaction', count: 5 },
      ]);
      expect(
        unwrap(await repo.backfillDaily('bot-a', [{ ...row, count: 10 }])).skippedDays,
      ).toEqual([DAY]);
    });
  });

  it('returns a DatabaseError when the database is unreachable', async () => {
    const repo = await withClosedConnection(
      async (connection) => new MongoUsageRepo(await open(connection)),
    );
    const row = { day: DAY, feature: 'cmd:/talk', kind: 'interaction' as const, count: 1 };
    expect(isErr(await repo.addDailyCounts('bot-a', [row]))).toBe(true);
    expect(
      isErr(
        await repo.addMemberCounts('bot-a', [
          { day: DAY, member: 'u1', messages: 1, interactions: 0, expiresAt },
        ]),
      ),
    ).toBe(true);
    expect(isErr(await repo.backfillDaily('bot-a', [row]))).toBe(true);
  });
});

describe('MongoBotPresenceRepo (integration)', () => {
  const presence = (bot: string, guilds: { id: string; name: string }[]) => ({
    bot,
    name: `name-${bot}`,
    guilds,
    logDirAvailable: true,
    usageEnabled: true,
    updatedAt: new Date(1_000),
  });

  it('keeps one entry per bot, replaced on every save', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoBotPresenceRepo(await open(connection));
      unwrap(await repo.save(presence('b', [{ id: 'g1', name: 'One' }])));
      unwrap(await repo.save(presence('a', [{ id: 'g1', name: 'One' }])));
      unwrap(await repo.save(presence('a', [{ id: 'g2', name: 'Two' }])));
      expect(unwrap(await repo.list())).toEqual([
        presence('a', [{ id: 'g2', name: 'Two' }]),
        presence('b', [{ id: 'g1', name: 'One' }]),
      ]);
    });
  });

  it('stores the personality key and reads entries without one', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await open(connection);
      const repo = new MongoBotPresenceRepo(conn);
      unwrap(await repo.save({ ...presence('a', []), key: 'tomori' }));
      await conn.models.BotPresence.collection.insertOne({ ...presence('b', []) });
      const [first, second] = unwrap(await repo.list());
      expect(first).toMatchObject({ bot: 'a', key: 'tomori' });
      expect(second).not.toHaveProperty('key');
    });
  });

  it('returns a DatabaseError when the database is unreachable', async () => {
    const repo = await withClosedConnection(
      async (connection) => new MongoBotPresenceRepo(await open(connection)),
    );
    expect(isErr(await repo.save(presence('a', [])))).toBe(true);
    expect(isErr(await repo.list())).toBe(true);
  });
});
