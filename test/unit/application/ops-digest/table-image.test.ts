/** The weekly table images: PNGs sized to their rows at 2x, and the daily axes. */
import { describe, expect, it } from 'vitest';

import {
  DAILY_BAR_MAX,
  dailyBarHeights,
  drawHealthTable,
  drawSourcesTable,
  drawUsageTable,
  usageBarHeights,
  type UsageTableRow,
} from '../../../../src/application/ops-digest/table-image';

const usageRow = (name: string, daily: readonly number[]): UsageTableRow => ({
  kind: 'guild',
  name,
  active: '39',
  users: '12',
  reach: 0.31,
  reachText: '31%',
  retention: '—',
  uses: '87',
  change: '▲12%',
  direction: 'up',
  daily,
  peak: `最高 ${Math.max(...daily)}`,
});

const usageLabels = {
  columns: ['Guild', '活躍成員', '使用者', '觸及率', '留存', '互動', '每日互動（次）'],
  caption: '觸及率＝使用者 ÷ 活躍成員 ｜ 留存＝上週使用者本週回來的比例',
};

const width = (png: Buffer): number => png.readUInt32BE(16);
const height = (png: Buffer): number => png.readUInt32BE(20);

describe('dailyBarHeights', () => {
  it('scales every row on one axis set by the largest day of any row', () => {
    expect(
      dailyBarHeights([{ daily: [0, 10, 30] }, { daily: [3, 1, 0] }, { daily: [0, 0, 0] }]),
    ).toEqual([
      [0, 10, DAILY_BAR_MAX],
      [3, 1, 0],
      [0, 0, 0],
    ]);
  });

  it('keeps a day with any use at least one unit tall', () => {
    expect(dailyBarHeights([{ daily: [1000, 1] }])).toEqual([[DAILY_BAR_MAX, 1]]);
  });

  it('draws nothing when no row has a use', () => {
    expect(dailyBarHeights([{ daily: [0, 0] }])).toEqual([[0, 0]]);
    expect(dailyBarHeights([])).toEqual([]);
  });
});

describe('usageBarHeights', () => {
  it('scales bot totals and guild rows on separate axes', () => {
    expect(
      usageBarHeights([
        { kind: 'bot', daily: [0, 60] },
        { kind: 'guild', daily: [0, 15] },
        { kind: 'folded', daily: [30, 0] },
        { kind: 'bot', daily: [30, 0] },
        { kind: 'guild', daily: [10, 0] },
      ]),
    ).toEqual([
      [0, DAILY_BAR_MAX],
      [0, 15],
      [DAILY_BAR_MAX, 0],
      [15, 0],
      [10, 0],
    ]);
  });
});

describe('drawUsageTable', () => {
  it('draws one row per bot or guild at twice the layout size', () => {
    const one = drawUsageTable([usageRow('露露卡的小屋', [3, 5, 0, 9, 12, 8, 10])], usageLabels);
    const three = drawUsageTable(
      [
        { ...usageRow('tomori', [1, 2, 3, 4, 5, 6, 7]), kind: 'bot' },
        {
          ...usageRow(
            'B with a very long name that does not fit the column',
            [0, 0, 0, 0, 0, 0, 1],
          ),
          reach: undefined,
          reachText: '—',
          active: '—',
        },
        { ...usageRow('其他 3 個 guild', [9, 9, 9, 9, 9, 9, 9]), kind: 'folded' },
      ],
      usageLabels,
    );
    expect(one.subarray(1, 4).toString()).toBe('PNG');
    expect(width(one)).toBe(2080);
    expect(height(three) - height(one)).toBe(2 * 2 * 54);
  });
});

describe('drawHealthTable', () => {
  it('draws one row per bot', () => {
    const row = (bot: string) => ({
      bot,
      status: 'ok' as const,
      cells: [
        { text: '99.9%', tone: 'normal' as const },
        { text: '1（0）', tone: 'normal' as const },
        { text: '3', tone: 'warning' as const },
        { text: '5', tone: 'normal' as const },
        { text: 'CWA 6 次', tone: 'warning' as const },
      ],
    });
    const labels = { columns: ['Bot', '可用率', '重啟（異常）', '錯誤', '警告', '上游中斷'] };
    const one = drawHealthTable([row('nijika')], labels);
    const two = drawHealthTable([row('nijika'), row('tomori')], labels);
    expect(one.subarray(1, 4).toString()).toBe('PNG');
    expect(height(two) - height(one)).toBe(2 * 40);
  });
});

describe('drawSourcesTable', () => {
  it('draws one row per section and host', () => {
    const cells = ['10', '60%', '90%', '0%', '1.5s'].map((text) => ({
      text,
      tone: 'normal' as const,
    }));
    const section = { kind: 'section' as const, name: 'nijika · Threads', cells: [] };
    const host = (name: string) => ({ kind: 'host' as const, name, cells });
    const labels = {
      columns: ['Bot · 平台／來源', '詢問', '有影片', '可用', '無回應', '平均回應'],
    };
    const two = drawSourcesTable([section, host('fzthreads.com')], labels);
    const three = drawSourcesTable(
      [
        section,
        host('fzthreads.com'),
        host('a-very-long-proxy-host-name.that.does.not.fit.example'),
      ],
      labels,
    );
    expect(two.subarray(1, 4).toString()).toBe('PNG');
    expect(width(two)).toBe(2080);
    expect(height(three) - height(two)).toBe(2 * 32);
  });
});
