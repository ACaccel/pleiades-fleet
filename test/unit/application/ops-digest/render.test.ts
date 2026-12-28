/**
 * Digest cards: the exact daily and weekly text in zh-TW and en, the accent
 * by state, the image attachments and their alt text fallback, missing
 * member data, unavailable health, and the "N more" line within the V2
 * text budget.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { digestText } from '../../../../src/application/ops-digest';
import type { DigestData } from '../../../../src/application/ops-digest/collect';
import { availabilityText, featureLabel } from '../../../../src/application/ops-digest/format';
import {
  availability,
  botKpis,
  HEALTH_TABLE_FILE,
  renderDailyDigest,
  renderWeeklyDigest,
  SOURCES_TABLE_FILE,
  USAGE_TABLE_FILE,
} from '../../../../src/application/ops-digest/render';
import {
  bindTranslator,
  createDefaultTranslator,
  type BoundTranslate,
} from '../../../../src/core/i18n';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';
import {
  countV2Components,
  v2TextLength,
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
} from '../../../../src/infra/discord/v2';
import {
  calmKonata,
  calmTomori,
  digestFixture,
  guild,
  NOW_MS,
  previewSource,
  troubledNijika,
  quietHealth,
} from '../../../fixtures/ops-digest';
import { v2Accent, v2Galleries } from '../../../fixtures/discord/v2-card';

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

const DAILY_ZH = [
  '## 日報 · 12/06（日）',
  '🟡 **4 件需要處理**',
  '> **nijika**　`/talk` 處理失敗 1 次 · `a1b2c3`',
  '> **nijika**　錯誤 2 次（social-feed 2）',
  '> **nijika**　X 帳號 `@missing_account` 整天讀不到',
  '> **konata**　Broken DB 的使用量讀不到',
  '🟡 **nijika**　互動 **86** ▲32% · 使用者 **8** · 有活動 guild **2**/2 · 錯誤 **3**',
  '🟢 **tomori**　互動 **96** ▲9% · 使用者 **12** · 有活動 guild **2**/3 · 錯誤 **0**',
  '🟢 **konata**　互動 **0** ±0 · 使用者 **—** · 有活動 guild **0**/2 · 錯誤 **0**',
].join('\n');

const DAILY_EN = [
  '## Daily digest · 12/06 (Sun)',
  '🟡 **4 to act on**',
  '> **nijika** — `/talk` failed 1 time(s) · `a1b2c3`',
  '> **nijika** — 2 error(s): social-feed 2',
  '> **nijika** — X account `@missing_account` unreadable all day',
  '> **konata** — usage in Broken DB unreadable',
  '🟡 **nijika** — Interactions **86** ▲32% · Users **8** · Active guilds **2**/2 · Errors **3**',
  '🟢 **tomori** — Interactions **96** ▲9% · Users **12** · Active guilds **2**/3 · Errors **0**',
  '🟢 **konata** — Interactions **0** ±0 · Users **—** · Active guilds **0**/2 · Errors **0**',
].join('\n');

const WEEKLY_ZH = [
  '## 週報 · 11/30 – 12/06',
  '-# 與前一週比較',
  '🟡 **4 件需要處理** · 可用率 100%',
  '> **nijika**　`/talk` 處理失敗 1 次 · `a1b2c3`',
  '> **nijika**　錯誤 2 次（social-feed 2）',
  '> **nijika**　X 帳號 `@missing_account` 整週讀不到 → 檢查訂閱',
  '> **konata**　Broken DB 的使用量讀不到',
  '### 健康狀態',
  '[image]',
  '### 使用量',
  '[image]',
  '### 重點',
  '📈 Rising Room　互動 +33%，`/talk` +40%',
  '🆕 `preview:twitter` 首次被使用（17 次）',
  '📉 小圈圈　使用者 4 → 2',
  '-# 無活動：konata 1 · 沉寂：Quiet Place（tomori）3 週',
].join('\n');

const WEEKLY_EN = [
  '## Weekly digest · 11/30 – 12/06',
  '-# Compared with the week before',
  '🟡 **4 to act on** · availability 100%',
  '> **nijika** — `/talk` failed 1 time(s) · `a1b2c3`',
  '> **nijika** — 2 error(s): social-feed 2',
  '> **nijika** — X account `@missing_account` unreadable all week → check the subscription',
  '> **konata** — usage in Broken DB unreadable',
  '### Health',
  '[image]',
  '### Usage',
  '[image]',
  '### Highlights',
  '📈 Rising Room — interactions +33%, `/talk` +40%',
  '🆕 `preview:twitter` used for the first time (17×)',
  '📉 小圈圈 — users 4 → 2',
  '-# No activity: konata 1 · Quiet: Quiet Place (tomori) 3 wk',
].join('\n');

const PNG = { health: Buffer.from('health'), usage: Buffer.from('usage') };

describe('renderDailyDigest', () => {
  it('renders the action items and one KPI line per bot', () => {
    const message = renderDailyDigest(digestFixture('daily'), zh);
    expect(digestText(message)).toBe(DAILY_ZH);
    expect(v2Accent(message)).toBe(EMBED_COLORS.warning);
    expect(message.files).toEqual([]);
    expect(digestText(renderDailyDigest(digestFixture('daily'), en))).toBe(DAILY_EN);
  });

  it('says all clear with an ok accent and no quote block', () => {
    const base = digestFixture('daily');
    const data: DigestData = { ...base, bots: [calmTomori], guilds: base.guilds.slice(0, 1) };
    const message = renderDailyDigest(data, zh);
    expect(digestText(message)).toBe(
      [
        '## 日報 · 12/06（日）',
        '🟢 **一切正常**',
        '🟢 **tomori**　互動 **87** ▲12% · 使用者 **12** · 有活動 guild **1**/1 · 錯誤 **0**',
      ].join('\n'),
    );
    expect(v2Accent(message)).toBe(EMBED_COLORS.success);
    expect(digestText(renderDailyDigest(data, en))).toBe(
      [
        '## Daily digest · 12/06 (Sun)',
        '🟢 **All clear**',
        '🟢 **tomori** — Interactions **87** ▲12% · Users **12** · Active guilds **1**/1 · Errors **0**',
      ].join('\n'),
    );
  });

  it('shows a dash for users on a day imported from logs only', () => {
    const base = digestFixture('daily');
    const imported = guild(
      calmTomori,
      'Log Only',
      { 'cmd:/talk': 5 },
      { 'cmd:/talk': 5 },
      { active: 0, users: 0 },
      base.period.days,
    );
    const data: DigestData = { ...base, bots: [calmTomori], guilds: [imported] };
    expect(digestText(renderDailyDigest(data, zh))).toBe(
      [
        '## 日報 · 12/06（日）',
        '🟢 **一切正常**',
        '🟢 **tomori**　互動 **5** ±0 · 使用者 **—** · 有活動 guild **1**/1 · 錯誤 **0**',
      ].join('\n'),
    );
    expect(digestText(renderDailyDigest(data, en))).toContain('Users **—**');
  });

  it("keeps each bot apart and counts a member once across one bot's guilds", () => {
    const base = digestFixture('daily');
    const days = base.period.days;
    const data: DigestData = {
      ...base,
      guilds: [
        guild(calmTomori, 'Shared', { 'cmd:/a': 4 }, {}, { active: 5, users: 3 }, days),
        guild(
          calmTomori,
          'Second',
          { 'cmd:/a': 1 },
          { 'cmd:/a': 2 },
          { active: 2, users: 2 },
          days,
        ),
        guild(troubledNijika, 'Shared', { 'cmd:/b': 2 }, {}, { active: 5, users: 2 }, days),
        guild(troubledNijika, 'Idle', {}, {}, { active: 0, users: 0 }, days),
      ],
    };
    expect(botKpis(data)).toEqual([
      {
        bot: 'nijika',
        mark: 'warning',
        usage: { uses: 2, previousUses: 0, users: 2, activeGuilds: 1, guilds: 2 },
        errors: 3,
      },
      {
        bot: 'tomori',
        mark: 'ok',
        usage: { uses: 5, previousUses: 2, users: 3, activeGuilds: 2, guilds: 2 },
        errors: 0,
      },
      { bot: 'konata', mark: 'ok', usage: undefined, errors: 0 },
    ]);
  });

  it('says usage is not recorded for a bot without guilds and dashes unreadable logs', () => {
    const base = digestFixture('daily');
    const off = {
      ...calmKonata,
      health: { status: 'unavailable' as const, reason: 'logs_off' as const },
    };
    const data: DigestData = { ...base, bots: [off], guilds: [] };
    expect(digestText(renderDailyDigest(data, zh))).toContain(
      '⚪ **konata**　未記錄使用量 · 錯誤 **—**',
    );
    expect(digestText(renderDailyDigest(data, en))).toContain(
      '⚪ **konata** — usage not recorded · Errors **—**',
    );
  });

  it('gives an unexpected restart its local time and the failed accent', () => {
    const crashed = {
      ...calmKonata,
      health: {
        status: 'available' as const,
        health: quietHealth({
          restarts: { deploy: 0, unexpected: 1 },
          unexpectedAtMs: [Date.parse('2026-12-05T19:12:00Z')],
        }),
      },
    };
    const data = { ...digestFixture('daily'), bots: [crashed], guilds: [] };
    const message = renderDailyDigest(data, zh);
    expect(digestText(message)).toContain('> **konata**　異常重啟 1 次（03:12）');
    expect(v2Accent(message)).toBe(EMBED_COLORS.error);
    expect(digestText(renderDailyDigest(data, en))).toContain(
      '> **konata** — 1 unexpected restart(s) (03:12)',
    );
    const weekly = digestText(
      renderWeeklyDigest({ ...digestFixture('weekly'), bots: [crashed], guilds: [] }, zh, PNG),
    );
    expect(weekly).toContain('> **konata**　異常重啟 1 次 → 查看 journal');
  });

  it('hints at the log for a disabled plugin in the weekly card only', () => {
    const broken = {
      ...calmKonata,
      health: { status: 'available' as const, health: quietHealth({ disabledPlugins: ['usage'] }) },
    };
    const daily = digestText(
      renderDailyDigest({ ...digestFixture('daily'), bots: [broken], guilds: [] }, zh),
    );
    const weekly = digestText(
      renderWeeklyDigest({ ...digestFixture('weekly'), bots: [broken], guilds: [] }, zh, PNG),
    );
    expect(daily).toContain('> **konata**　停用了 `usage`');
    expect(daily).not.toContain('→');
    expect(weekly).toContain('> **konata**　停用了 `usage` → 查看 log');
  });

  it('warns about error-level log lines in both cards', () => {
    const noisy = {
      ...calmKonata,
      health: {
        status: 'available' as const,
        health: quietHealth({
          errors: 857,
          errorSources: [
            { source: 'social-feed', count: 856 },
            { source: 'router', count: 1 },
          ],
        }),
      },
    };
    for (const kind of ['daily', 'weekly'] as const) {
      const data = { ...digestFixture(kind), bots: [noisy], guilds: [] };
      const message =
        kind === 'daily' ? renderDailyDigest(data, zh) : renderWeeklyDigest(data, zh, PNG);
      const text = digestText(message);
      expect(text).toContain('🟡 **1 件需要處理**');
      expect(text).toContain('> **konata**　錯誤 857 次（social-feed 856、router 1）');
      expect(v2Accent(message)).toBe(EMBED_COLORS.warning);
    }
    const daily = renderDailyDigest({ ...digestFixture('daily'), bots: [noisy], guilds: [] }, zh);
    expect(digestText(daily)).toContain('🟡 **konata**　未記錄使用量 · 錯誤 **857**');
    expect(v2Accent(daily)).toBe(EMBED_COLORS.warning);
  });

  it('shows unavailable health instead of failing', () => {
    const bots = [
      { ...calmTomori, health: { status: 'unavailable' as const, reason: 'no_log_dir' as const } },
      { ...calmKonata, health: { status: 'unavailable' as const, reason: 'no_log_dir' as const } },
    ];
    const text = digestText(renderDailyDigest({ ...digestFixture('daily'), bots, guilds: [] }, zh));
    expect(text).toContain(
      '⚪ **tomori**　未記錄使用量 · 錯誤 **—**\n⚪ **konata**　未記錄使用量 · 錯誤 **—**',
    );
    expect(text).toContain('-# tomori、konata 沒有健康狀態資料：未設定 LOG_DIR');
  });

  it('flags a bot that stopped reporting its presence', () => {
    const stale = { ...calmKonata, updatedAt: new Date(NOW_MS - 72 * 3_600_000) };
    const text = digestText(
      renderDailyDigest({ ...digestFixture('daily'), bots: [stale], guilds: [] }, zh),
    );
    expect(text).toContain('> **konata**　已 72 小時未回報狀態');
  });

  it('limits a long attention list', () => {
    const bots = Array.from({ length: 40 }, (_, index) => ({
      ...calmKonata,
      name: `bot-${index}`,
      health: {
        status: 'available' as const,
        health: quietHealth({ disabledPlugins: ['usage', 'llm-chat', 'notification-relay'] }),
      },
    }));
    const message = renderDailyDigest({ ...digestFixture('daily'), bots, guilds: [] }, zh);
    expect(v2TextLength(message.components)).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components(message.components)).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
    expect(digestText(message)).toMatch(/> 還有 \d+ 件/);
  });
});

describe('renderWeeklyDigest', () => {
  it('renders items with hints, both tables as images and the highlights', () => {
    const message = renderWeeklyDigest(digestFixture('weekly'), zh, PNG);
    expect(digestText(message)).toBe(WEEKLY_ZH);
    expect(v2Accent(message)).toBe(EMBED_COLORS.warning);
    expect(message.files).toEqual([
      { name: HEALTH_TABLE_FILE, data: PNG.health },
      { name: USAGE_TABLE_FILE, data: PNG.usage },
    ]);
    expect(digestText(renderWeeklyDigest(digestFixture('weekly'), en, PNG))).toBe(WEEKLY_EN);
  });

  it('puts each table in its own gallery with the alt text as description', () => {
    const message = renderWeeklyDigest(digestFixture('weekly'), zh, PNG);
    const galleries = v2Galleries(message);
    expect(galleries).toHaveLength(2);
    expect(galleries.map((items) => items.map((item) => item.url))).toEqual([
      [`attachment://${HEALTH_TABLE_FILE}`],
      [`attachment://${USAGE_TABLE_FILE}`],
    ]);
    expect(galleries[0]?.[0]?.description).toMatch(/^健康狀態 · nijika：可用率 100%/);
    expect(galleries[1]?.[0]?.description).toMatch(/^使用量 · nijika 合計：/);
    expect(digestText(message)).not.toContain('可用率 100%、');
  });

  it('posts the alt text of a table as a muted line when its image could not be drawn', () => {
    const message = renderWeeklyDigest(digestFixture('weekly'), zh, { health: PNG.health });
    const text = digestText(message);
    expect(text.match(/\[image\]/g)).toHaveLength(1);
    expect(text).toContain('### 使用量\n-# 使用量 · nijika 合計：活躍成員 20');
    expect(message.files.map((file) => file.name)).toEqual([HEALTH_TABLE_FILE]);
  });

  it('says all clear and leaves out highlights when nothing changed', () => {
    const base = digestFixture('weekly');
    const message = renderWeeklyDigest({ ...base, bots: [calmTomori], guilds: [] }, zh, PNG);
    expect(digestText(message)).toBe(
      [
        '## 週報 · 11/30 – 12/06',
        '-# 與前一週比較',
        '🟢 **一切正常** · 可用率 100%',
        '### 健康狀態',
        '[image]',
        '### 使用量',
        '-# 這段期間沒有使用紀錄',
      ].join('\n'),
    );
    expect(v2Accent(message)).toBe(EMBED_COLORS.success);
    expect(message.files.map((file) => file.name)).toEqual([HEALTH_TABLE_FILE]);
  });

  describe('inactive footer', () => {
    const footer = (extra: DigestData['guilds'], t: BoundTranslate): string | undefined => {
      const base = digestFixture('weekly');
      const text = digestText(
        renderWeeklyDigest({ ...base, guilds: [...base.guilds.slice(0, 2), ...extra] }, t, PNG),
      );
      return text.split('\n').filter((line) => /^-# (無活動|沉寂|No activity|Quiet)/.test(line))[0];
    };
    const days = digestFixture('weekly').period.days;
    const idle = (botDigest: typeof calmTomori, name: string, lastActiveDay: string | null) =>
      guild(botDigest, name, {}, {}, { active: 0, users: 0 }, days, { lastActiveDay });
    const never = [
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => idle(calmTomori, `T${n}`, null)),
      ...[1, 2, 3].map((n) => idle(calmKonata, `K${n}`, null)),
      idle(troubledNijika, 'N1', null),
    ];

    it('counts guilds that never had activity per bot only', () => {
      expect(footer(never, zh)).toBe('-# 無活動：tomori 7、konata 3、nijika 1');
      expect(footer(never, en)).toBe('-# No activity: tomori 7, konata 3, nijika 1');
    });

    it('names guilds that went quiet', () => {
      const quiet = [idle(calmTomori, "AC's Room", '2026-11-10')];
      expect(footer(quiet, zh)).toBe("-# 沉寂：AC's Room（tomori）3 週");
      expect(footer(quiet, en)).toBe("-# Quiet: AC's Room (tomori) 3 wk");
    });

    it('counts a guild idle for a single week instead of naming it', () => {
      const brief = [idle(calmTomori, 'A', '2026-11-26')];
      expect(footer(brief, zh)).toBe('-# 無活動：tomori 1');
      expect(footer(brief, en)).toBe('-# No activity: tomori 1');
    });

    it('names at most three quiet guilds, longest quiet first, then the total', () => {
      const quiet = [
        idle(calmTomori, 'A', '2026-11-10'),
        idle(calmKonata, 'B', '2026-10-01'),
        idle(troubledNijika, 'C', '2026-11-03'),
        idle(calmTomori, 'D', '2026-11-17'),
        idle(calmTomori, 'E', '2026-11-12'),
      ];
      expect(footer(quiet, zh)).toBe(
        '-# 沉寂：B（konata）9 週、C（nijika）4 週、A（tomori）3 週 等 5 個',
      );
      expect(footer(quiet, en)).toBe(
        '-# Quiet: B (konata) 9 wk, C (nijika) 4 wk, A (tomori) 3 wk, 5 in all',
      );
    });

    it('joins both parts on one line', () => {
      const both = [...never.slice(0, 2), idle(calmKonata, "AC's Room", '2026-11-10')];
      expect(footer(both, zh)).toBe("-# 無活動：tomori 2 · 沉寂：AC's Room（konata）3 週");
      expect(footer(both, en)).toBe("-# No activity: tomori 2 · Quiet: AC's Room (konata) 3 wk");
    });

    it('omits the footer when every guild has activity', () => {
      expect(footer([], zh)).toBeUndefined();
    });
  });

  it('ranks the largest changes, at most three', () => {
    const base = digestFixture('weekly');
    const guilds = [
      guild(
        calmTomori,
        'Rising',
        { 'cmd:/a': 200 },
        { 'cmd:/a': 100 },
        { active: 5, users: 5 },
        base.period.days,
      ),
      guild(
        calmTomori,
        'Falling',
        { 'cmd:/a': 20 },
        { 'cmd:/a': 100 },
        { active: 5, users: 2, previousUsers: 5 },
        base.period.days,
      ),
      guild(
        calmTomori,
        'Steady',
        { 'cmd:/a': 101 },
        { 'cmd:/a': 100 },
        { active: 5, users: 5 },
        base.period.days,
      ),
      guild(
        calmTomori,
        'Newish',
        { 'cmd:/a': 41, 'cmd:/b': 9 },
        { 'cmd:/a': 50 },
        { active: 5, users: 5 },
        base.period.days,
      ),
      guild(
        calmTomori,
        'Tiny',
        { 'cmd:/a': 4 },
        { 'cmd:/a': 1 },
        { active: 5, users: 5 },
        base.period.days,
      ),
    ];
    const text = digestText(renderWeeklyDigest({ ...base, guilds }, zh, PNG));
    const highlights = text.split('### 重點\n')[1]?.split('\n');
    expect(highlights).toEqual([
      '📈 Rising　互動 +100%',
      '📉 Falling　互動 -80%，使用者 5 → 2',
      '🆕 `/b` 首次被使用（9 次）',
    ]);
  });
});

describe('render helpers', () => {
  it('rounds availability down to one decimal', () => {
    expect(availabilityText(1)).toBe('100%');
    expect(availabilityText(0.99996)).toBe('100%');
    expect(availabilityText(0.99949)).toBe('99.9%');
    expect(availabilityText(0.95)).toBe('95.0%');
  });

  it('labels features compactly', () => {
    expect(featureLabel('cmd:/talk')).toBe('`/talk`');
    expect(featureLabel('ctx:Delete message')).toBe('`Delete message`');
    expect(featureLabel('btn:giveaway')).toBe('`btn:giveaway`');
  });

  it('averages availability over bots with readable logs', () => {
    const data = digestFixture('weekly');
    const length = data.period.endMs - data.period.startMs;
    const down = {
      ...calmKonata,
      health: { status: 'available' as const, health: quietHealth({ downtimeMs: length / 10 }) },
    };
    const off = {
      ...calmTomori,
      health: { status: 'unavailable' as const, reason: 'logs_off' as const },
    };
    expect(availability({ ...data, bots: [down, calmKonata, off] })).toBeCloseTo(0.95);
    expect(availability({ ...data, bots: [off] })).toBeUndefined();
  });
});

describe('preview sources', () => {
  const dead = { video: 0, image: 0, weakImage: 0, text: 0 };
  const withSources = (kind: 'daily' | 'weekly', ...hosts: ReturnType<typeof previewSource>[]) => ({
    ...digestFixture(kind),
    bots: [
      {
        ...calmKonata,
        health: { status: 'available' as const, health: quietHealth({ previewSources: hosts }) },
      },
    ],
    guilds: [],
  });
  const failing = [
    previewSource({ host: 'good.example' }),
    previewSource({ host: 'bad`.example', ...dead, unusable: 10 }),
  ];
  const down = [previewSource({ provider: 'twitter', ...dead, unusable: 0, failed: 10 })];

  it('names failing proxy hosts, with the hint in the weekly card only', () => {
    const daily = digestText(renderDailyDigest(withSources('daily', ...failing), zh));
    expect(daily).toContain('> **konata**　Threads 預覽來源 `bad.example` 幾乎無法使用');
    expect(daily).not.toContain('→');
    expect(v2Accent(renderDailyDigest(withSources('daily', ...failing), zh))).toBe(
      EMBED_COLORS.warning,
    );
    expect(digestText(renderWeeklyDigest(withSources('weekly', ...failing), en, PNG))).toContain(
      '> **konata** — Threads preview source `bad.example` barely usable → replace the proxy in the config',
    );
  });

  it('reports a link source without any working proxy as failed', () => {
    const daily = renderDailyDigest(withSources('daily', ...down), zh);
    expect(digestText(daily)).toContain('> **konata**　X 預覽來源全部失效，連結沒有預覽');
    expect(v2Accent(daily)).toBe(EMBED_COLORS.error);
    expect(digestText(renderDailyDigest(withSources('daily', ...down), en))).toContain(
      '> **konata** — every X preview source failed; links get no preview',
    );
    expect(digestText(renderWeeklyDigest(withSources('weekly', ...down), zh, PNG))).toContain(
      '> **konata**　X 預覽來源整週全部失效，連結沒有預覽 → 更換設定中的 proxy',
    );
  });

  it('adds the sources table between health and usage on the weekly card', () => {
    const sources = Buffer.from('sources');
    const message = renderWeeklyDigest(withSources('weekly', previewSource()), zh, {
      ...PNG,
      sources,
    });
    expect(digestText(message)).toContain(
      '### 健康狀態\n[image]\n### 預覽來源\n[image]\n### 使用量',
    );
    // This fixture has no guild, so the usage table has no image to attach.
    expect(message.files).toEqual([
      { name: HEALTH_TABLE_FILE, data: PNG.health },
      { name: SOURCES_TABLE_FILE, data: sources },
    ]);
    expect(v2Galleries(message)[1]?.[0]?.description).toBe(
      '預覽來源 · konata Threads a.example：詢問 10、有影片 60%、可用 90%、無回應 0%、平均回應 1.5s',
    );
  });

  it('posts the alt text when the sources image could not be drawn', () => {
    const message = renderWeeklyDigest(withSources('weekly', previewSource()), zh, PNG);
    expect(digestText(message)).toContain(
      '### 預覽來源\n-# 預覽來源 · konata Threads a.example：詢問 10、',
    );
    expect(message.files.map((file) => file.name)).not.toContain(SOURCES_TABLE_FILE);
  });

  it('leaves the section out when no bot reported proxy hosts', () => {
    expect(digestText(renderWeeklyDigest(digestFixture('weekly'), zh, PNG))).not.toContain(
      '預覽來源',
    );
  });
});
