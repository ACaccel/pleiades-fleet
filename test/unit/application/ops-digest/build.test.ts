/**
 * `buildOpsDigest`: daily and weekly cards from sources, both table images
 * on the weekly card, and the alt text in place of a table that cannot be drawn.
 */
import { describe, expect, it, vi } from 'vitest';

import type * as TableImage from '../../../../src/application/ops-digest/table-image';

import {
  buildOpsDigest,
  digestText,
  type DigestSources,
} from '../../../../src/application/ops-digest';
import { createDefaultTranslator } from '../../../../src/core/i18n';
import { ok } from '../../../../src/core/result';
import { previewSource, quietHealth } from '../../../fixtures/ops-digest';
import { spyLogger } from '../../../fixtures/runtime';

let drawFails = false;
vi.mock('../../../../src/application/ops-digest/table-image', async (importOriginal) => {
  const actual = await importOriginal<typeof TableImage>();
  return {
    ...actual,
    drawUsageTable: (...args: Parameters<typeof actual.drawUsageTable>) => {
      if (drawFails) throw new Error('font missing');
      return actual.drawUsageTable(...args);
    },
  };
});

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

const build = async (kind: 'daily' | 'weekly', from: DigestSources = sources) => {
  const logger = spyLogger();
  const message = await buildOpsDigest(from, {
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
    expect(digestText(message)).toContain('## 日報 · 12/06（日）');
    expect(digestText(message)).toContain('🟢 **一切正常**');
    expect(message.files).toEqual([]);
  });

  it('attaches both tables to the weekly card', async () => {
    drawFails = false;
    const { message } = await build('weekly');
    expect(message.files.map((file) => file.name)).toEqual([
      'ops-digest-health.png',
      'ops-digest-usage.png',
    ]);
    for (const file of message.files) expect(file.data.subarray(1, 4).toString()).toBe('PNG');
    expect(digestText(message).match(/\[image\]/g)).toHaveLength(2);
  });

  it('attaches the preview sources table when a bot reported proxy hosts', async () => {
    drawFails = false;
    const { message } = await build('weekly', {
      ...sources,
      readHealth: async () => quietHealth({ previewSources: [previewSource()] }),
    });
    expect(message.files.map((file) => file.name)).toEqual([
      'ops-digest-health.png',
      'ops-digest-sources.png',
      'ops-digest-usage.png',
    ]);
    for (const file of message.files) expect(file.data.subarray(1, 4).toString()).toBe('PNG');
  });

  it('posts the alt text of a table that cannot be drawn', async () => {
    drawFails = true;
    const { message, logger } = await build('weekly');
    expect(message.files.map((file) => file.name)).toEqual(['ops-digest-health.png']);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(digestText(message)).toContain('-# 使用量 · tomori 合計：活躍成員 1');
  });
});
