import { describe, expect, it } from 'vitest';

import { parseUsageConfig } from '../../../../src/application/usage';
import { parseBotConfig } from '../../../../src/bot/config-schema';

describe('usage config', () => {
  it('defaults every field when the block is absent', () => {
    expect(parseUsageConfig(undefined)).toEqual({
      enabled: true,
      timeZone: 'Asia/Taipei',
      memberRetentionDays: 365,
    });
  });

  it('accepts a full block', () => {
    expect(
      parseUsageConfig({
        enabled: false,
        timeZone: 'UTC',
        memberRetentionDays: 30,
        hubGuildId: '123456789012345678',
      }),
    ).toEqual({
      enabled: false,
      timeZone: 'UTC',
      memberRetentionDays: 30,
      hubGuildId: '123456789012345678',
    });
  });

  it.each([
    { timeZone: 'Mars/Olympus' },
    { memberRetentionDays: 0 },
    { memberRetentionDays: 1.5 },
    { memberRetentionDays: 3651 },
    { hubGuildId: 'hub' },
    { unknown: true },
  ])('rejects %j', (block) => {
    expect(() => parseUsageConfig(block)).toThrow();
  });

  it('is accepted by the recording bots and rejected by the others', () => {
    const usage = { hubGuildId: '123456789012345678' };
    for (const bot of ['konata', 'nijika', 'tomori'] as const) {
      expect(() => parseBotConfig(bot, { usage }, 'test')).not.toThrow();
    }
    expect(() => parseBotConfig('gopher', { usage }, 'test')).toThrow(/usage/);
  });
});
