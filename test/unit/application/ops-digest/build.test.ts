/**
 * `buildOpsDigest`: daily and weekly cards from sources, the table image on
 * the weekly card, and the text-only weekly card when drawing fails.
 */
/* eslint-disable import-x/first */
import { describe, expect, it, vi } from 'vitest';

let drawFails = false;
vi.mock('../../../../src/application/ops-digest/table-image', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../../src/application/ops-digest/table-image')>();
  return {
    ...actual,
    drawGuildTable: (...args: Parameters<typeof actual.drawGuildTable>) => {
      if (drawFails) throw new Error('font missing');
      return actual.drawGuildTable(...args);
    },
  };
});

import {
  buildOpsDigest,
  digestText,
  type DigestSources,
} from '../../../../src/application/ops-digest';
import { createDefaultTranslator } from '../../../../src/core/i18n';
import { ok } from '../../../../src/core/result';
import { quietHealth } from '../../../fixtures/ops-digest';
import { spyLogger } from '../../../fixtures/runtime';

const sources: DigestSources = {
  presence: async () =>
    ok([
      {
        bot: 'tomori-id',
        name: 'tomori',
        guilds: [{ id: '100000000000000001', name: 'Guild One' }],
        logDirAvailable: true,
        usageEnabled: true,
        updatedAt: new Date('2026-12-06T23:00:00Z'),
      },
    ]),
  usage: async () => ({
    dailyCounts: async (_bot, from) =>
      ok([{ day: from, feature: 'cmd:/talk', kind: 'interaction' as const, count: 4 }]),
    memberTotals: async () => ok([{ member: 'a', messages: 2, interactions: 4 }]),
    lastActiveDay: async () => ok(undefined),
    presence: async () => ok([]),
  }),
  logRoot: '/logs',
  readHealth: async () => quietHealth(),
};

const build = async (kind: 'daily' | 'weekly') => {
  const logger = spyLogger();
  const message = await buildOpsDigest(sources, {
    kind,
    today: '2026-12-07',
    timeZone: 'Asia/Taipei',
    nowMs: Date.parse('2026-12-07T01:00:00Z'),
    translator: await createDefaultTranslator({
      localesDir: 'src/i18n/locales',
      fallbackLocale: 'zh-TW',
    }),
    logger,
  });
  return { message, logger };
};

describe('buildOpsDigest', () => {
  it('builds the daily card', async () => {
    const { message } = await build('daily');
    expect(digestText(message)).toContain('## 營運摘要 · 2026-12-06');
    expect(digestText(message)).toContain('🟢 **運作正常**');
    expect(message.files).toEqual([]);
  });

  it('attaches the guild table to the weekly card', async () => {
    drawFails = false;
    const { message } = await build('weekly');
    expect(message.files).toHaveLength(1);
    expect(message.files[0]?.data.subarray(1, 4).toString()).toBe('PNG');
    expect(digestText(message)).toContain('[image]');
  });

  it('posts the weekly text alone when the table cannot be drawn', async () => {
    drawFails = true;
    const { message, logger } = await build('weekly');
    expect(message.files).toEqual([]);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(digestText(message)).toContain('-# **Guild One** · tomori');
  });
});
