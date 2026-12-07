/**
 * Digest cards: the full zh-TW text of both cards for one fixture, the
 * accent by state, the image attachment, unavailable health, and the
 * degradation to "N more" lines within the V2 text budget.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { digestText } from '../../../../src/application/ops-digest';
import type { DigestData } from '../../../../src/application/ops-digest/collect';
import {
  availability,
  featureLabel,
  reachBar,
  renderDailyDigest,
  renderWeeklyDigest,
  TABLE_FILE,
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
  troubledNijika,
  quietHealth,
} from '../../../fixtures/ops-digest';
import { v2Accent } from '../../../fixtures/v2-card';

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
  '## 營運摘要 · 2026-12-06',
  '-# Asia/Taipei · 與前一日比較',
  '🟡 **4 項需注意**',
  '> **nijika** 互動失敗 1 次：`/talk` `a1b2c3`',
  '> **nijika** 錯誤 2 次（social-feed 2）',
  '> **nijika** 動態追蹤整天失敗：`x/missing_account`',
  '> **konata** 在 Broken DB 的使用量無法讀取',
  '### 運行',
  '🟡 **nijika** · 🟢 **tomori** · 🟢 **konata**',
  '-# 重啟 1 次（部署 1、異常 0）· 錯誤 3（social-feed 2、router 1） · 警告 6 · Discord 重連 2 次（接續 2）',
  '-# 上游：CWA 地震報告失敗 1 次，最長 4 分鐘，已恢復；動態追蹤失敗 2 次，最長 40 分鐘，1 個仍失敗',
  '### 使用量',
  '**露露卡的小屋** · *tomori*',
  '`███░░░░░░░` 觸及 31% · 12/39 人 · 互動 87 ▲12% · 回應佔訊息 12%',
  '-# 熱門：`/fun gay` 40 · `auto_reply:keyword` 30 · `preview:twitter` 17',
  "**AC's Room** · *nijika*",
  '互動 6 ▲20% · 使用者 2',
  '-# 熱門：`/talk` 5 · `Delete message` 1',
  '-# 無活動：tomori 1 個 guild、konata 1 個 guild',
].join('\n');

const WEEKLY_ZH = [
  '## 營運週報 · 2026-11-30 – 2026-12-06',
  '-# Asia/Taipei · 與前一週比較',
  '🟡 **4 項需注意** · 可用率 100%',
  '> **nijika** 互動失敗 1 次：`/talk` `a1b2c3`',
  '> **nijika** 錯誤 2 次（social-feed 2）',
  '> **nijika** 動態追蹤整天失敗：`x/missing_account`',
  '> **konata** 在 Broken DB 的使用量無法讀取',
  '### 重點',
  '＋ **露露卡的小屋**（tomori）開始使用 `preview:twitter`：17 次',
  '### 各 guild',
  '[image]',
  '-# **露露卡的小屋** · tomori · 觸及 31% · 留存 100% · 互動 87 ▲12% · 人均 7.3',
  "-# **AC's Room** · nijika · 觸及 — · 留存 — · 互動 6 ▲20% · 人均 3",
  '-# 無活動：konata 1 · 沉寂：Quiet Place（tomori）3 週',
].join('\n');

describe('renderDailyDigest', () => {
  it('renders the daily card: verdict, health and usage per guild', () => {
    const message = renderDailyDigest(digestFixture('daily'), zh);
    expect(digestText(message)).toBe(DAILY_ZH);
    expect(v2Accent(message)).toBe(EMBED_COLORS.warning);
    expect(message.files).toEqual([]);
  });

  it('renders the same card in English', () => {
    const text = digestText(renderDailyDigest(digestFixture('daily'), en));
    expect(text).toContain('**Needs attention: 4**');
    expect(text).toContain('> **nijika** logged 2 error(s): social-feed 2');
    expect(text).toContain('`███░░░░░░░` reach 31% · 12/39 members · uses 87 ▲12%');
    expect(text).not.toMatch(/ops_digest\./);
  });

  it('says all clear with an ok accent when nothing needs attention', () => {
    const data: DigestData = { ...digestFixture('daily'), bots: [calmTomori], guilds: [] };
    const message = renderDailyDigest(data, zh);
    const text = digestText(message);
    expect(text).toContain('🟢 **運作正常**');
    expect(text).not.toContain('>');
    expect(text).toContain('-# 沒有可列出的 guild');
    expect(v2Accent(message)).toBe(EMBED_COLORS.success);
  });

  it('uses the failed accent for an unexpected restart', () => {
    const crashed = {
      ...calmKonata,
      health: {
        status: 'available' as const,
        health: quietHealth({ restarts: { deploy: 0, unexpected: 2 } }),
      },
    };
    const message = renderDailyDigest({ ...digestFixture('daily'), bots: [crashed] }, zh);
    expect(digestText(message)).toContain('> **konata** 異常重啟 2 次');
    expect(v2Accent(message)).toBe(EMBED_COLORS.error);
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
        kind === 'daily' ? renderDailyDigest(data, zh) : renderWeeklyDigest(data, zh, undefined);
      const text = digestText(message);
      expect(text).toContain('🟡 **1 項需注意**');
      expect(text).toContain('> **konata** 錯誤 857 次（social-feed 856、router 1）');
    }
    const daily = renderDailyDigest({ ...digestFixture('daily'), bots: [noisy], guilds: [] }, zh);
    expect(digestText(daily)).toContain('🟡 **konata**');
    expect(v2Accent(daily)).toBe(EMBED_COLORS.warning);
  });

  it('shows unavailable health instead of failing', () => {
    const bots = [
      { ...calmTomori, health: { status: 'unavailable' as const, reason: 'no_log_dir' as const } },
      { ...calmKonata, health: { status: 'unavailable' as const, reason: 'no_log_dir' as const } },
    ];
    const text = digestText(renderDailyDigest({ ...digestFixture('daily'), bots, guilds: [] }, zh));
    expect(text).toContain('⚪ **tomori** · ⚪ **konata**');
    expect(text).toContain('-# tomori、konata 的運行資料無法取得：未設定 LOG_DIR');
    expect(text).not.toContain('重啟');
  });

  it('flags a bot that stopped reporting its presence', () => {
    const stale = { ...calmKonata, updatedAt: new Date(NOW_MS - 72 * 3_600_000) };
    const text = digestText(
      renderDailyDigest({ ...digestFixture('daily'), bots: [stale], guilds: [] }, zh),
    );
    expect(text).toContain('> **konata** 已 72 小時未回報狀態');
  });

  it('turns guilds beyond the text budget into a "more" line', () => {
    const base = digestFixture('daily');
    const many = Array.from({ length: 80 }, (_, index) =>
      guild(
        calmTomori,
        `Guild number ${index} with a long enough name`,
        {
          'guild:messages': 50,
          'cmd:/fun gay': 80 - index,
          'auto_reply:keyword': 4,
          'preview:twitter': 2,
        },
        { 'cmd:/fun gay': 10 },
        { active: 20, users: 5 },
        base.period.days,
      ),
    );
    const message = renderDailyDigest({ ...base, guilds: many }, zh);
    expect(v2TextLength(message.components)).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components(message.components)).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
    expect(digestText(message)).toMatch(/-# 還有 \d+ 個 guild 未列出/);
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
    expect(digestText(message)).toMatch(/> 還有 \d+ 項/);
  });
});

describe('renderWeeklyDigest', () => {
  it('renders the weekly card with the table image and its text fallback', () => {
    const message = renderWeeklyDigest(digestFixture('weekly'), zh, Buffer.from('png'));
    expect(digestText(message)).toBe(WEEKLY_ZH);
    expect(v2Accent(message)).toBe(EMBED_COLORS.info);
    expect(message.files.map((file) => file.name)).toEqual([TABLE_FILE]);
  });

  it('posts the text alone when the image could not be drawn', () => {
    const message = renderWeeklyDigest(digestFixture('weekly'), zh, undefined);
    expect(digestText(message)).not.toContain('[image]');
    expect(message.files).toEqual([]);
  });

  it('says when nothing changed notably', () => {
    const text = digestText(
      renderWeeklyDigest({ ...digestFixture('weekly'), guilds: [] }, zh, Buffer.from('png')),
    );
    expect(text).toContain('-# 本週沒有明顯變化');
    expect(text).not.toContain('[image]');
  });

  describe('inactive footer', () => {
    const footer = (extra: DigestData['guilds'], t: BoundTranslate): string | undefined => {
      const base = digestFixture('weekly');
      const text = digestText(
        renderWeeklyDigest(
          { ...base, guilds: [...base.guilds.slice(0, 2), ...extra] },
          t,
          undefined,
        ),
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
        { active: 5, users: 5 },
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
    const text = digestText(renderWeeklyDigest({ ...base, guilds }, zh, undefined));
    const highlights = text.split('### 重點\n')[1]?.split('\n### ')[0]?.split('\n');
    expect(highlights).toEqual([
      '▲ **Rising**（tomori）互動 200，比上週多 100%',
      '▼ **Falling**（tomori）互動 20，比上週少 80%',
      '＋ **Newish**（tomori）開始使用 `/b`：9 次',
    ]);
  });
});

describe('render helpers', () => {
  it('draws a ten-cell reach bar', () => {
    expect(reachBar(0)).toBe('`░░░░░░░░░░`');
    expect(reachBar(0.31)).toBe('`███░░░░░░░`');
    expect(reachBar(1.4)).toBe('`██████████`');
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
