/**
 * A digest that degrades a bot's health or a guild's usage to "unreadable"
 * logs the cause under the `ops-digest` component, so the operator can tell
 * why a row is blank.
 */
import { describe, expect, it, vi } from 'vitest';

import { collectDigest, type DigestSources } from '../../../../src/application/ops-digest/collect';
import { digestPeriod } from '../../../../src/application/ops-digest/period';
import { DatabaseError } from '../../../../src/core/errors';
import { err, ok } from '../../../../src/core/result';
import type { BotPresence, UsageReportRepo } from '../../../../src/persistence/repositories';
import { quietHealth } from '../../../fixtures/ops-digest';
import { spyLogger } from '../../../fixtures/runtime';

const GUILD_ID = '100000000000000001';
const NOW = Date.parse('2026-12-07T01:00:00Z');
const daily = digestPeriod('daily', '2026-12-07', 'Asia/Taipei');

const failure = new DatabaseError({
  code: 'DATABASE_UNKNOWN',
  messageKey: 'errors:db.query_failed',
  context: { operation: 'test' },
});

const presence: BotPresence = {
  bot: 'tomori-id',
  key: 'tomori',
  name: 'Tomori',
  guilds: [{ id: GUILD_ID, name: 'Guild One' }],
  logDirAvailable: true,
  usageEnabled: true,
  updatedAt: new Date('2026-12-06T00:00:00Z'),
};

const repo = (overrides: Partial<UsageReportRepo> = {}): UsageReportRepo => ({
  dailyCounts: vi.fn(async () => ok([])),
  memberTotals: vi.fn(async () => ok([])),
  lastActiveDay: vi.fn(async () => ok(undefined)),
  presence: vi.fn(async () => ok([])),
  ...overrides,
});

const sources = (overrides: Partial<DigestSources> = {}): DigestSources => ({
  presence: async () => ok([presence]),
  usage: async () => repo(),
  logRoot: '/logs',
  readHealth: vi.fn(async () => quietHealth()),
  ...overrides,
});

describe('collectDigest logging', () => {
  it('logs why a guild usage read failed and still reports the guild', async () => {
    const logger = spyLogger();
    const data = await collectDigest(
      sources({ usage: async () => repo({ memberTotals: async () => err(failure) }) }),
      daily,
      NOW,
      logger,
    );
    expect(data.guilds[0]?.stats).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'ops-digest', err: failure, bot: 'tomori-id' }),
      'ops-digest: guild usage could not be read',
    );
  });

  it('logs why a bot log directory could not be read', async () => {
    const logger = spyLogger();
    const cause = new Error('EACCES');
    const data = await collectDigest(
      sources({ readHealth: async () => Promise.reject(cause) }),
      daily,
      NOW,
      logger,
    );
    expect(data.bots[0]?.health).toEqual({ status: 'unavailable', reason: 'unreadable' });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'ops-digest', err: cause, bot: 'tomori-id' }),
      'ops-digest: bot log health could not be read',
    );
  });

  it('logs nothing when every read succeeds', async () => {
    const logger = spyLogger();
    await collectDigest(sources(), daily, NOW, logger);
    expect(logger.error).not.toHaveBeenCalled();
  });
});
