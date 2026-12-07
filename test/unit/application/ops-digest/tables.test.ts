/**
 * Weekly table data: health cells per bot, usage rows sorted and folded
 * into one "other" row, dashes for missing member data, and the alt text.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import type { DigestData } from '../../../../src/application/ops-digest/collect';
import {
  ALT_MAX_LENGTH,
  healthTable,
  USAGE_ROWS_MAX,
  usageRowData,
  usageTable,
} from '../../../../src/application/ops-digest/tables';
import {
  bindTranslator,
  createDefaultTranslator,
  type BoundTranslate,
} from '../../../../src/core/i18n';
import {
  calmKonata,
  calmTomori,
  digestFixture,
  guild,
  quietHealth,
} from '../../../fixtures/ops-digest';

let zh: BoundTranslate;
let en: BoundTranslate;

beforeAll(async () => {
  zh = bindTranslator(
    await createDefaultTranslator({ localesDir: 'src/i18n/locales', fallbackLocale: 'zh-TW' }),
  );
  en = bindTranslator(
    await createDefaultTranslator({ localesDir: 'src/i18n/locales', fallbackLocale: 'en' }),
  );
});

const weekly = (): DigestData => digestFixture('weekly');

/** `count` guilds with uses `count`, `count - 1`, … and members in each. */
const manyGuilds = (count: number): DigestData => {
  const base = weekly();
  return {
    ...base,
    guilds: Array.from({ length: count }, (_, index) =>
      guild(
        calmTomori,
        `G${index + 1}`,
        { 'guild:messages': 10, 'cmd:/a': (count - index) * 7 },
        { 'cmd:/a': (count - index) * 7 },
        { active: 4, users: 2, previousUsers: 2 },
        base.period.days,
      ),
    ),
  };
};

describe('healthTable', () => {
  it('formats each bot with tones, dashes for missing logs, and the alt text', () => {
    const base = weekly();
    const crashed = {
      ...calmKonata,
      health: {
        status: 'available' as const,
        health: quietHealth({
          restarts: { deploy: 2, unexpected: 1 },
          downtimeMs: (base.period.endMs - base.period.startMs) / 50,
        }),
      },
    };
    const off = {
      ...calmTomori,
      health: { status: 'unavailable' as const, reason: 'logs_off' as const },
    };
    const table = healthTable({ ...base, bots: [crashed, off] }, zh);
    expect(table.labels.columns).toEqual([
      'Bot',
      '可用率',
      '重啟（異常）',
      '錯誤',
      '警告',
      '上游中斷',
    ]);
    expect(table.rows).toEqual([
      {
        bot: 'konata',
        status: 'failed',
        cells: [
          { text: '98.0%', tone: 'warning' },
          { text: '3（1）', tone: 'failed' },
          { text: '0', tone: 'muted' },
          { text: '0', tone: 'muted' },
          { text: '—', tone: 'muted' },
        ],
      },
      {
        bot: 'tomori',
        status: 'muted',
        cells: Array.from({ length: 5 }, () => ({ text: '—', tone: 'muted' })),
      },
    ]);
    expect(table.alt).toBe(
      '運行 · konata：可用率 98.0%、重啟（異常）3（1）、錯誤 0、警告 0、上游中斷 —；' +
        'tomori：可用率 —、重啟（異常）—、錯誤 —、警告 —、上游中斷 —',
    );
  });

  it('lists upstream outages per source', () => {
    const table = healthTable(weekly(), en);
    expect(table.rows.map((row) => row.cells[4]?.text)).toEqual(['feeds 2×', 'CWA 1×', '—']);
    expect(table.alt).toMatch(
      /^Health · nijika: availability 100%, restarts \(unexpected\) 1 \(0\)/,
    );
  });
});

describe('usageTable', () => {
  it('sorts by interactions and shows dashes where member data is missing', () => {
    const table = usageTable(weekly(), zh);
    expect(
      table?.rows.map((row) => [row.guild, row.active, row.users, row.reachText, row.retention]),
    ).toEqual([
      ['露露卡的小屋', '39', '12', '31%', '100%'],
      ['Rising Room', '20', '8', '40%', '100%'],
      ['小圈圈', '10', '2', '20%', '0%'],
      ["AC's Room", '—', '2', '—', '—'],
    ]);
    expect(table?.rows[0]).toMatchObject({
      bot: 'tomori',
      uses: '87',
      change: '▲12%',
      direction: 'up',
      daily: [6, 11, 6, 16, 11, 22, 15],
      peak: '最高 22',
    });
    expect(table?.labels.caption).toBe(
      '觸及率＝使用者 ÷ 活躍成員 ｜ 留存＝上週使用者本週回來的比例 ｜ 每日互動：所有 guild 共用同一縱軸（次／日）',
    );
  });

  it('shows dashes, not zeros, for a guild whose days were imported from logs', () => {
    const base = weekly();
    const imported = guild(
      calmTomori,
      'Log Only',
      { 'cmd:/talk': 7 },
      {},
      { active: 0, users: 0 },
      base.period.days,
    );
    const row = usageTable({ ...base, guilds: [imported] }, zh)?.rows[0];
    expect(row).toMatchObject({
      active: '—',
      users: '—',
      reach: undefined,
      reachText: '—',
      retention: '—',
    });
  });

  it('writes the alt text with every row', () => {
    const base = weekly();
    const table = usageTable({ ...base, guilds: base.guilds.slice(0, 2) }, zh);
    expect(table?.alt).toBe(
      '使用量 · 露露卡的小屋（tomori）：活躍成員 39、使用者 12、觸及率 31%、留存 100%、互動 87 ▲12%、每日 6/11/6/16/11/22/15；' +
        "AC's Room（nijika）：活躍成員 —、使用者 2、觸及率 —、留存 —、互動 6 ▲20%、每日 0/1/0/1/1/2/1",
    );
    expect(usageTable({ ...base, guilds: base.guilds.slice(1, 2) }, en)?.alt).toBe(
      "Usage · AC's Room (nijika): active —, users 2, reach —, retention —, interactions 6 ▲20%, per day 0/1/0/1/1/2/1",
    );
  });

  it('caps the alt text at the gallery description limit', () => {
    const table = usageTable(manyGuilds(200), zh);
    expect(table?.rows).toHaveLength(USAGE_ROWS_MAX);
    expect((table?.alt.length ?? 0) <= ALT_MAX_LENGTH).toBe(true);
  });

  it('is absent when no guild had activity', () => {
    expect(usageTable({ ...weekly(), guilds: [] }, zh)).toBeUndefined();
  });
});

describe('usageRowData', () => {
  it('keeps every guild when they fit', () => {
    expect(usageRowData(manyGuilds(USAGE_ROWS_MAX)).map((row) => row.guild)).toEqual(
      Array.from({ length: USAGE_ROWS_MAX }, (_, index) => `G${index + 1}`),
    );
  });

  it('folds the guilds beyond the limit into one summed row', () => {
    const rows = usageRowData(manyGuilds(10));
    expect(rows).toHaveLength(USAGE_ROWS_MAX);
    expect(rows.slice(0, 7).map((row) => row.guild)).toEqual([
      'G1',
      'G2',
      'G3',
      'G4',
      'G5',
      'G6',
      'G7',
    ]);
    const other = rows[7];
    // G8..G10 have uses 21, 14 and 7, four active members and two users each.
    expect(other).toMatchObject({
      bot: undefined,
      folded: 3,
      active: 12,
      users: 6,
      reach: 0.5,
      uses: 42,
      previousUses: 42,
    });
    expect(other?.retention).toBe(0);
    expect(other?.daily.reduce((sum, value) => sum + value, 0)).toBe(42);
    const table = usageTable(manyGuilds(10), zh);
    expect(table?.rows[7]).toMatchObject({
      guild: '其他 3 個 guild',
      bot: undefined,
      active: '12',
      change: '±0',
    });
    expect(usageTable(manyGuilds(10), en)?.rows[7]?.guild).toBe('3 other guilds');
  });

  it('leaves folded member measures unknown when no folded guild has them', () => {
    const base = weekly();
    const guilds = Array.from({ length: 10 }, (_, index) =>
      guild(
        calmTomori,
        `L${index}`,
        { 'cmd:/a': 20 - index },
        {},
        { active: 0, users: 0 },
        base.period.days,
      ),
    );
    const other = usageRowData({ ...base, guilds }).at(-1);
    expect(other).toMatchObject({
      folded: 3,
      active: undefined,
      users: undefined,
      reach: undefined,
      retention: undefined,
    });
  });
});
