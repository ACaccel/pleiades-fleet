/**
 * `MongoOpsDigestRunRepo` claims a period once, even under a race, lets a
 * stale claim be taken over and keeps a posted one; `MongoUsageReportRepo`
 * reads usage and the presence registry without creating anything.
 */
import type { Connection } from 'mongoose';
import { describe, expect, it } from 'vitest';

import { asGuildId } from '../../../src/core/ids';
import { isErr, unwrap } from '../../../src/core/result';
import type { GuildConnection } from '../../../src/persistence/connection';
import { MongoOpsDigestRunRepo } from '../../../src/persistence/repositories/ops-digest-run.repo';
import { MongoUsageReportRepo } from '../../../src/persistence/repositories/usage-report.repo';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import {
  withClosedConnection,
  withFreshConnection,
  withIsolatedConnection,
} from '../helpers/mongo';

const guildId = asGuildId('999999999999999991');
const open = (connection: Connection): Promise<GuildConnection> =>
  new StaticConnectionManager(connection).getConnection(guildId);
const key = { bot: 'konata', kind: 'daily' as const, period: '2026-12-06' };
const at = (iso: string): Date => new Date(iso);

describe('MongoOpsDigestRunRepo (integration)', () => {
  it('claims a period once and keeps it after posting', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await open(connection);
      const repo = new MongoOpsDigestRunRepo(conn);
      const now = at('2026-12-07T01:00:00Z');
      const stale = at('2026-12-07T00:50:00Z');
      expect(unwrap(await repo.claim(key, now, stale))).toBe(true);
      expect(unwrap(await repo.claim(key, now, stale))).toBe(false);
      expect(unwrap(await repo.claim({ ...key, kind: 'weekly' }, now, stale))).toBe(true);
      unwrap(await repo.markPosted(key, 'm1', now));
      const later = at('2026-12-07T05:00:00Z');
      expect(unwrap(await repo.claim(key, later, later))).toBe(false);
      unwrap(await repo.release(key));
      const stored = await conn.models.OpsDigestRun.findOne({ kind: 'daily' }).lean();
      expect(stored).toMatchObject({ state: 'posted', message_id: 'm1', posted_at: now });
    });
  });

  it('lets one of two racing claims win', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoOpsDigestRunRepo(await open(connection));
      const now = at('2026-12-07T01:00:00Z');
      const results = await Promise.all(
        Array.from({ length: 4 }, () => repo.claim(key, now, at('2026-12-07T00:50:00Z'))),
      );
      expect(results.map(unwrap).filter(Boolean)).toHaveLength(1);
    });
  });

  it('takes over a stale claim and releases an unposted one', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoOpsDigestRunRepo(await open(connection));
      unwrap(await repo.claim(key, at('2026-12-07T01:00:00Z'), at('2026-12-07T00:50:00Z')));
      expect(
        unwrap(await repo.claim(key, at('2026-12-07T01:20:00Z'), at('2026-12-07T01:10:00Z'))),
      ).toBe(true);
      unwrap(await repo.release(key));
      expect(
        unwrap(await repo.claim(key, at('2026-12-07T01:21:00Z'), at('2026-12-07T01:11:00Z'))),
      ).toBe(true);
    });
  });

  it('rejects a malformed period', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoOpsDigestRunRepo(await open(connection));
      await expect(repo.release({ ...key, period: '12/06' })).rejects.toThrow(TypeError);
    });
  });

  it('returns errors when the database is unreachable', async () => {
    const repo = await withClosedConnection(
      async (connection) => new MongoOpsDigestRunRepo(await open(connection)),
    );
    const now = at('2026-12-07T01:00:00Z');
    expect(isErr(await repo.claim(key, now, now))).toBe(true);
    expect(isErr(await repo.markPosted(key, 'm1', now))).toBe(true);
    expect(isErr(await repo.release(key))).toBe(true);
  });
});

describe('MongoUsageReportRepo (integration)', () => {
  it('reads counts, member totals, the last active day and presence', async () => {
    await withIsolatedConnection(async (connection) => {
      const db = connection.getClient().db(connection.name);
      await db.collection('usage_daily').insertMany([
        { bot: 'b', day: '2026-12-05', feature: 'cmd:/talk', kind: 'interaction', count: 2 },
        { bot: 'b', day: '2026-12-06', feature: 'guild:messages', kind: 'baseline', count: 9 },
        { bot: 'b', day: '2026-12-06', feature: 'feed:post:x', kind: 'broadcast', count: 4 },
        { bot: 'b', day: '2026-12-07', feature: 'cmd:/talk', kind: 'interaction', count: 1 },
        { bot: 'other', day: '2026-12-06', feature: 'cmd:/talk', kind: 'interaction', count: 5 },
      ]);
      await db.collection('usage_members_daily').insertMany([
        { bot: 'b', day: '2026-12-05', member: 'u1', messages: 1, interactions: 2 },
        { bot: 'b', day: '2026-12-06', member: 'u1', messages: 3, interactions: 0 },
        { bot: 'b', day: '2026-12-06', member: 'u2', messages: 0, interactions: 1 },
      ]);
      await db.collection('ops_bot_presence').insertMany([
        {
          bot: 'a',
          name: 'Old Release',
          guilds: [],
          logDirAvailable: false,
          usageEnabled: false,
          updatedAt: at('2026-12-06T00:00:00Z'),
        },
        {
          bot: 'b',
          key: 'tomori',
          name: 'Bot',
          guilds: [{ id: '1', name: 'One' }],
          logDirAvailable: true,
          usageEnabled: true,
          updatedAt: at('2026-12-07T00:00:00Z'),
        },
      ]);
      const repo = new MongoUsageReportRepo(db);
      const counts = unwrap(await repo.dailyCounts('b', '2026-12-05', '2026-12-06'));
      expect(counts.map((row) => `${row.day} ${row.feature} ${row.count}`).sort()).toEqual([
        '2026-12-05 cmd:/talk 2',
        '2026-12-06 feed:post:x 4',
        '2026-12-06 guild:messages 9',
      ]);
      const members = unwrap(await repo.memberTotals('b', '2026-12-05', '2026-12-06'));
      expect([...members].sort((a, b) => a.member.localeCompare(b.member))).toEqual([
        { member: 'u1', messages: 4, interactions: 2 },
        { member: 'u2', messages: 0, interactions: 1 },
      ]);
      expect(unwrap(await repo.lastActiveDay('b', '2026-12-06'))).toBe('2026-12-06');
      expect(unwrap(await repo.lastActiveDay('b', '2026-12-04'))).toBeUndefined();
      expect(unwrap(await repo.presence())).toEqual([
        {
          bot: 'a',
          name: 'Old Release',
          guilds: [],
          logDirAvailable: false,
          usageEnabled: false,
          updatedAt: at('2026-12-06T00:00:00Z'),
        },
        {
          bot: 'b',
          key: 'tomori',
          name: 'Bot',
          guilds: [{ id: '1', name: 'One' }],
          logDirAvailable: true,
          usageEnabled: true,
          updatedAt: at('2026-12-07T00:00:00Z'),
        },
      ]);
    });
  });

  it('creates nothing in a database it reads', async () => {
    await withIsolatedConnection(async (connection) => {
      const db = connection.getClient().db(`${connection.name}_absent`);
      const repo = new MongoUsageReportRepo(db);
      expect(unwrap(await repo.dailyCounts('b', '2026-12-01', '2026-12-07'))).toEqual([]);
      expect(unwrap(await repo.memberTotals('b', '2026-12-01', '2026-12-07'))).toEqual([]);
      expect(unwrap(await repo.lastActiveDay('b', '2026-12-07'))).toBeUndefined();
      expect(unwrap(await repo.presence())).toEqual([]);
      expect(await db.listCollections().toArray()).toEqual([]);
    });
  });

  it('rejects malformed days and returns errors when unreachable', async () => {
    const repo = await withClosedConnection(
      async (connection) => new MongoUsageReportRepo(connection.getClient().db(connection.name)),
    );
    await expect(repo.dailyCounts('b', 'x', '2026-12-07')).rejects.toThrow(TypeError);
    expect(isErr(await repo.dailyCounts('b', '2026-12-01', '2026-12-07'))).toBe(true);
    expect(isErr(await repo.memberTotals('b', '2026-12-01', '2026-12-07'))).toBe(true);
    expect(isErr(await repo.lastActiveDay('b', '2026-12-07'))).toBe(true);
    expect(isErr(await repo.presence())).toBe(true);
  });
});
