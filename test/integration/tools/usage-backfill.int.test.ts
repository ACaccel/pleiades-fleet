/**
 * The usage log backfill against a real database: an applied import writes
 * counts with `source: 'backfill'` and a rerun changes nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  applyCounts,
  usageRepoOn,
  type UsageCounts,
} from '../../../tools/migration/one-off/usage-backfill';
import { uniqueGuildId, withFreshConnection } from '../helpers/mongo';

afterEach(() => vi.restoreAllMocks());

describe('usage backfill', () => {
  it('writes imported counts once and is idempotent on rerun', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await withFreshConnection(async (connection) => {
      const guildId = uniqueGuildId();
      const counts: UsageCounts = new Map([
        [guildId, new Map([['2026-10-08', new Map([['cmd:/talk', 3]])]])],
      ]);
      const repoFor = (id: string) => usageRepoOn(connection, id);
      const database = connection.useDb(guildId);
      try {
        expect(await applyCounts('bot-1', counts, repoFor)).toBe(true);
        expect(await applyCounts('bot-1', counts, repoFor)).toBe(true);
        const rows = await database
          .collection('usage_daily')
          .find({}, { projection: { _id: 0, __v: 0 } })
          .toArray();
        expect(rows).toEqual([
          {
            bot: 'bot-1',
            day: '2026-10-08',
            feature: 'cmd:/talk',
            kind: 'interaction',
            count: 3,
            source: 'backfill',
          },
        ]);
      } finally {
        await database.dropDatabase();
      }
    });
  });
});
