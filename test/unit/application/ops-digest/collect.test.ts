/**
 * Digest collection: the registry is required, health degrades to a reason,
 * a guild whose usage cannot be read is kept as unreadable, and a weekly
 * digest looks up how long an inactive guild has been quiet.
 */
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  collectDigest,
  weeksInactive,
  type DigestSources,
} from '../../../../src/application/ops-digest/collect';
import { digestPeriod } from '../../../../src/application/ops-digest/period';
import { DatabaseError } from '../../../../src/core/errors';
import { err, ok } from '../../../../src/core/result';
import type { BotPresence, UsageReportRepo } from '../../../../src/persistence/repositories';
import { quietHealth } from '../../../fixtures/ops-digest';

const failure = new DatabaseError({
  code: 'DATABASE_UNKNOWN',
  messageKey: 'errors:db.query_failed',
  context: { operation: 'test' },
});

const presence = (overrides: Partial<BotPresence> = {}): BotPresence => ({
  bot: 'tomori-id',
  key: 'tomori',
  name: '初華黑大將軍',
  guilds: [{ id: '100000000000000001', name: 'Guild One' }],
  logDirAvailable: true,
  usageEnabled: true,
  updatedAt: new Date('2026-12-06T00:00:00Z'),
  ...overrides,
});

const repo = (overrides: Partial<UsageReportRepo> = {}): UsageReportRepo => ({
  dailyCounts: vi.fn(async () =>
    ok([{ day: '2026-12-06', feature: 'cmd:/talk', kind: 'interaction' as const, count: 4 }]),
  ),
  memberTotals: vi.fn(async () => ok([{ member: 'a', messages: 2, interactions: 4 }])),
  lastActiveDay: vi.fn(async () => ok('2026-11-01')),
  presence: vi.fn(async () => ok([])),
  ...overrides,
});

const sources = (overrides: Partial<DigestSources> = {}): DigestSources => ({
  presence: async () => ok([presence()]),
  usage: async () => repo(),
  logRoot: '/logs',
  readHealth: vi.fn(async () => quietHealth({ errors: 2 })),
  ...overrides,
});

const daily = digestPeriod('daily', '2026-12-07', 'Asia/Taipei');
const weekly = digestPeriod('weekly', '2026-12-07', 'Asia/Taipei');
const NOW = Date.parse('2026-12-07T01:00:00Z');

describe('collectDigest', () => {
  it('reads health from the bot log directory and usage per guild', async () => {
    const input = sources();
    const data = await collectDigest(input, daily, NOW);
    expect(input.readHealth).toHaveBeenCalledWith(join('/logs', 'tomori-id'), daily.days, daily);
    expect(data.bots[0]?.health).toEqual({
      status: 'available',
      health: quietHealth({ errors: 2 }),
    });
    expect(data.guilds[0]).toMatchObject({
      guildName: 'Guild One',
      botName: 'tomori',
      stats: { uses: 4, users: 1, active: 1 },
    });
  });

  it('fails when the registry cannot be read or is empty', async () => {
    await expect(
      collectDigest(sources({ presence: async () => err(failure) }), daily, NOW),
    ).rejects.toBe(failure);
    await expect(
      collectDigest(sources({ presence: async () => ok([]) }), daily, NOW),
    ).rejects.toThrow('lists no bot');
  });

  it('gives the reason health is unavailable', async () => {
    const none = await collectDigest(sources({ logRoot: undefined }), daily, NOW);
    expect(none.bots[0]?.health).toEqual({ status: 'unavailable', reason: 'no_log_dir' });
    const off = await collectDigest(
      sources({ presence: async () => ok([presence({ logDirAvailable: false })]) }),
      daily,
      NOW,
    );
    expect(off.bots[0]?.health).toEqual({ status: 'unavailable', reason: 'logs_off' });
    const unreadable = await collectDigest(
      sources({ readHealth: async () => Promise.reject(new Error('EACCES')) }),
      daily,
      NOW,
    );
    expect(unreadable.bots[0]?.health).toEqual({ status: 'unavailable', reason: 'unreadable' });
  });

  it('keeps a guild whose usage cannot be read as unreadable', async () => {
    const failing = await collectDigest(
      sources({ usage: async () => repo({ memberTotals: async () => err(failure) }) }),
      daily,
      NOW,
    );
    expect(failing.guilds[0]?.stats).toBeUndefined();
    const unreachable = await collectDigest(
      sources({ usage: async () => Promise.reject(failure) }),
      daily,
      NOW,
    );
    expect(unreachable.guilds[0]?.stats).toBeUndefined();
  });

  it('names bots by personality key, falls back to the username, and sorts by name', async () => {
    const data = await collectDigest(
      sources({
        presence: async () =>
          ok([
            presence({ bot: 'z-id', key: 'tomori', name: '初華黑大將軍' }),
            presence({ bot: 'y-id', key: undefined, name: 'Legacy Bot' }),
            presence({ bot: 'x-id', key: 'konata', name: 'こなた' }),
            presence({ bot: 'w-id', key: 'nijika', name: '伊地知虹夏' }),
          ]),
      }),
      daily,
      NOW,
    );
    expect(data.bots.map((bot) => bot.name)).toEqual(['konata', 'Legacy Bot', 'nijika', 'tomori']);
    expect(data.guilds.map((guild) => guild.botName)).toEqual(data.bots.map((bot) => bot.name));
  });

  it('skips usage of a bot that does not record it', async () => {
    const data = await collectDigest(
      sources({ presence: async () => ok([presence({ usageEnabled: false })]) }),
      daily,
      NOW,
    );
    expect(data.bots).toHaveLength(1);
    expect(data.guilds).toEqual([]);
  });

  it('looks up the last active day of an inactive guild in a weekly digest', async () => {
    const quiet = repo({
      dailyCounts: async () => ok([]),
      memberTotals: async () => ok([]),
      lastActiveDay: vi.fn(async () => ok(undefined)),
    });
    const data = await collectDigest(sources({ usage: async () => quiet }), weekly, NOW);
    expect(data.guilds[0]).toMatchObject({ lastActiveDay: null, stats: { inactive: true } });
    expect(quiet.lastActiveDay).toHaveBeenCalledWith('tomori-id', '2026-12-06');
    const dailyData = await collectDigest(sources({ usage: async () => quiet }), daily, NOW);
    expect(dailyData.guilds[0]?.lastActiveDay).toBeUndefined();
  });
});

describe('weeksInactive', () => {
  it('counts whole weeks', () => {
    expect(weeksInactive('2026-12-01', '2026-12-06')).toBe(0);
    expect(weeksInactive('2026-11-29', '2026-12-06')).toBe(1);
    expect(weeksInactive('2026-11-10', '2026-12-06')).toBe(3);
  });
});
