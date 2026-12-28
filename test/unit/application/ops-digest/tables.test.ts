/**
 * Weekly table data: health cells per bot, usage sections per bot with a
 * total row, guild rows sorted and folded into one "other" row, dashes for
 * missing member data, and the alt text.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import type { DigestData } from '../../../../src/application/ops-digest/collect';
import {
  ALT_MAX_LENGTH,
  GUILD_ROWS_PER_BOT,
  healthTable,
  sourcesTable,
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
  previewSource,
  quietHealth,
  troubledNijika,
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
      '健康狀態 · konata：可用率 98.0%、重啟（異常）3（1）、錯誤 0、警告 0、上游中斷 —；' +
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
  it('groups guilds under each bot total, sorted by interactions, with dashes for missing members', () => {
    const table = usageTable(weekly(), zh);
    expect(
      table?.rows.map((row) => [
        row.kind,
        row.name,
        row.active,
        row.users,
        row.reachText,
        row.retention,
        row.uses,
        row.change,
      ]),
    ).toEqual([
      ['bot', 'nijika', '20', '8', '40%', '100%', '86', '▲32%'],
      ['guild', 'Rising Room', '20', '8', '40%', '100%', '80', '▲33%'],
      ['guild', "AC's Room", '—', '2', '—', '—', '6', '▲20%'],
      ['bot', 'tomori', '49', '12', '29%', '71%', '96', '▲9%'],
      ['guild', '露露卡的小屋', '39', '12', '31%', '100%', '87', '▲12%'],
      ['guild', '小圈圈', '10', '2', '20%', '0%', '9', '▼10%'],
      ['bot', 'konata', '—', '—', '—', '—', '0', '±0'],
    ]);
    expect(table?.rows[4]).toMatchObject({
      direction: 'up',
      daily: [6, 11, 6, 16, 11, 22, 15],
      peak: '最高 22',
    });
    expect(table?.labels.columns[0]).toBe('Bot／Guild');
    expect(table?.labels.caption).toBe(
      '觸及率＝使用者 ÷ 活躍成員 ｜ 留存＝上週使用者本週回來的比例 ｜ 每日互動：bot 合計列共用一條縱軸，guild 列共用另一條（次／日）',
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
    const row = usageTable({ ...base, guilds: [imported] }, zh)?.rows[1];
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
      '使用量 · nijika 合計：活躍成員 —、使用者 2、觸及率 —、留存 —、互動 6 ▲20%、每日 0/1/0/1/1/2/1；' +
        "AC's Room：活躍成員 —、使用者 2、觸及率 —、留存 —、互動 6 ▲20%、每日 0/1/0/1/1/2/1；" +
        'tomori 合計：活躍成員 39、使用者 12、觸及率 31%、留存 100%、互動 87 ▲12%、每日 6/11/6/16/11/22/15；' +
        '露露卡的小屋：活躍成員 39、使用者 12、觸及率 31%、留存 100%、互動 87 ▲12%、每日 6/11/6/16/11/22/15',
    );
    expect(usageTable({ ...base, guilds: base.guilds.slice(1, 2) }, en)?.alt).toBe(
      'Usage · nijika total: active —, users 2, reach —, retention —, interactions 6 ▲20%, per day 0/1/0/1/1/2/1; ' +
        "AC's Room: active —, users 2, reach —, retention —, interactions 6 ▲20%, per day 0/1/0/1/1/2/1",
    );
  });

  it('caps the alt text at the gallery description limit', () => {
    const table = usageTable(manyGuilds(200), zh);
    expect(table?.rows).toHaveLength(1 + GUILD_ROWS_PER_BOT);
    expect((table?.alt.length ?? 0) <= ALT_MAX_LENGTH).toBe(true);
  });

  it('is absent when no guild had activity', () => {
    expect(usageTable({ ...weekly(), guilds: [] }, zh)).toBeUndefined();
  });
});

describe('usageRowData', () => {
  it('keeps every guild of a bot when they fit', () => {
    expect(usageRowData(manyGuilds(GUILD_ROWS_PER_BOT)).map((row) => row.name)).toEqual([
      'tomori',
      ...Array.from({ length: GUILD_ROWS_PER_BOT }, (_, index) => `G${index + 1}`),
    ]);
  });

  it("folds a bot's guilds beyond the limit into one summed row", () => {
    const rows = usageRowData(manyGuilds(6));
    expect(rows.map((row) => [row.kind, row.name])).toEqual([
      ['bot', 'tomori'],
      ['guild', 'G1'],
      ['guild', 'G2'],
      ['guild', 'G3'],
      ['folded', ''],
    ]);
    // G4..G6 have uses 21, 14 and 7, four active members and two users each.
    expect(rows[4]).toMatchObject({
      folded: 3,
      active: 12,
      users: 6,
      reach: 0.5,
      uses: 42,
      previousUses: 42,
    });
    expect(rows[4]?.retention).toBe(0);
    expect(rows[4]?.daily.reduce((sum, value) => sum + value, 0)).toBe(42);
    const table = usageTable(manyGuilds(6), zh);
    expect(table?.rows[4]).toMatchObject({
      kind: 'folded',
      name: '其他 3 個 guild',
      active: '12',
      change: '±0',
    });
    expect(usageTable(manyGuilds(6), en)?.rows[4]?.name).toBe('3 other guilds');
  });

  it('totals each bot over all its readable guilds and counts a member once', () => {
    const base = weekly();
    const days = base.period.days;
    const rows = usageRowData({
      ...base,
      guilds: [
        guild(
          troubledNijika,
          'A',
          { 'cmd:/a': 10 },
          { 'cmd:/a': 5 },
          { active: 4, users: 3 },
          days,
        ),
        guild(troubledNijika, 'B', { 'cmd:/a': 2 }, {}, { active: 6, users: 2 }, days),
        guild(troubledNijika, 'Idle', {}, { 'cmd:/a': 5 }, { active: 0, users: 0 }, days),
        {
          ...guild(troubledNijika, 'Broken', {}, {}, { active: 0, users: 0 }, days),
          stats: undefined,
        },
        { ...guild(calmKonata, 'Broken', {}, {}, { active: 0, users: 0 }, days), stats: undefined },
      ],
    });
    // Fixture members share ids, so B's two users are among A's three.
    expect(rows.map((row) => row.name)).toEqual(['nijika', 'A', 'B']);
    expect(rows[0]).toMatchObject({
      kind: 'bot',
      active: 10,
      users: 3,
      uses: 12,
      previousUses: 10,
      reach: 0.5,
    });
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
    const rows = usageRowData({ ...base, guilds });
    expect(rows.at(-1)).toMatchObject({
      kind: 'folded',
      folded: 7,
      active: undefined,
      users: undefined,
      reach: undefined,
      retention: undefined,
    });
    expect(rows[0]).toMatchObject({ kind: 'bot', users: undefined, reach: undefined });
  });
});

describe('sourcesTable', () => {
  const withSources = (...hosts: ReturnType<typeof previewSource>[]): DigestData => ({
    ...weekly(),
    bots: [
      {
        ...calmKonata,
        health: { status: 'available', health: quietHealth({ previewSources: hosts }) },
      },
      { ...calmTomori, health: { status: 'unavailable', reason: 'logs_off' } },
    ],
  });

  it('is absent when no bot reported a proxy host', () => {
    expect(sourcesTable(weekly(), zh)).toBeUndefined();
  });

  it('opens a section per bot and link source and lists its hosts in stored order', () => {
    const table = sourcesTable(
      withSources(
        previewSource({ host: 'b.example' }),
        previewSource({ host: 'a.example', video: 0, image: 0, text: 0, unusable: 4, failed: 6 }),
        previewSource({ provider: 'twitter', host: 'x.example', asked: 0, benched: 3 }),
        previewSource({ provider: 'mastodon', host: 'm.example', asked: 10, failed: 2 }),
      ),
      zh,
    );
    expect(table?.labels.columns).toEqual([
      'Bot · 平台／來源',
      '詢問',
      '有影片',
      '可用',
      '無回應',
      '平均回應',
    ]);
    expect(table?.rows.map((row) => [row.kind, row.name])).toEqual([
      ['section', 'konata · Threads'],
      ['host', 'b.example'],
      ['host', 'a.example'],
      ['section', 'konata · X'],
      ['host', 'x.example'],
      ['section', 'konata · mastodon'],
      ['host', 'm.example'],
    ]);
    expect(table?.rows[1]?.cells).toEqual([
      { text: '10', tone: 'normal' },
      { text: '60%', tone: 'normal' },
      { text: '90%', tone: 'normal' },
      { text: '0%', tone: 'muted' },
      { text: '1.5s', tone: 'normal' },
    ]);
    // Nothing usable and most probes unanswered: both shares are marked.
    expect(table?.rows[2]?.cells).toEqual([
      { text: '10', tone: 'normal' },
      { text: '0%', tone: 'muted' },
      { text: '0%', tone: 'failed' },
      { text: '60%', tone: 'failed' },
      { text: '3.8s', tone: 'normal' },
    ]);
    // Benched all period: no probe to take a share of.
    expect(table?.rows[4]?.cells.map((entry) => entry.text)).toEqual(['0', '—', '—', '—', '—']);
    expect(table?.rows[6]?.cells[3]).toEqual({ text: '20%', tone: 'warning' });
  });

  it('carries the same numbers as alt text in both languages', () => {
    const data = withSources(previewSource());
    expect(sourcesTable(data, zh)?.alt).toBe(
      '預覽來源 · konata Threads a.example：詢問 10、有影片 60%、可用 90%、無回應 0%、平均回應 1.5s',
    );
    expect(sourcesTable(data, en)?.alt).toBe(
      'Preview sources · konata Threads a.example: asked 10, video 60%, usable 90%, no answer 0%, avg answer 1.5s',
    );
  });

  it('shows a dash for the answer time of a host that never answered', () => {
    const table = sourcesTable(
      withSources(previewSource({ video: 0, image: 0, text: 0, unusable: 0, failed: 10 })),
      zh,
    );
    expect(table?.rows[1]?.cells.at(-1)).toEqual({ text: '—', tone: 'muted' });
  });
});
