/**
 * Digest data for render and attention tests: three bots, one with problems,
 * and guilds covering reach, counts-only, inactive and unreadable cases.
 */
import type { BotDigest, DigestData, GuildDigest } from '../../src/application/ops-digest/collect';
import type { LogHealth } from '../../src/application/ops-digest/log-health';
import { digestPeriod } from '../../src/application/ops-digest/period';
import { computeUsageStats } from '../../src/application/ops-digest/stats';
import type { OpsDigestKind } from '../../src/persistence/schemas';
import type { MemberUsageTotal, UsageDayCount } from '../../src/persistence/repositories';

export const NOW_MS = Date.parse('2026-12-07T01:00:00Z');

export const quietHealth = (overrides: Partial<LogHealth> = {}): LogHealth => ({
  restarts: { deploy: 0, unexpected: 0 },
  downtimeMs: 0,
  reconnects: 0,
  resumed: 0,
  errors: 0,
  warnings: 0,
  errorSources: [],
  upstream: [],
  disabledPlugins: [],
  handlerErrors: [],
  truncated: false,
  ...overrides,
});

const bot = (name: string, health: BotDigest['health']): BotDigest => ({
  bot: `${name}-id`,
  name,
  updatedAt: new Date(NOW_MS - 60 * 60 * 1000),
  health,
});

export const troubledNijika = bot('nijika', {
  status: 'available',
  health: quietHealth({
    restarts: { deploy: 1, unexpected: 0 },
    downtimeMs: 30_000,
    reconnects: 2,
    resumed: 2,
    errors: 3,
    warnings: 5,
    errorSources: [
      { source: 'social-feed', count: 2 },
      { source: 'router', count: 1 },
    ],
    upstream: [
      {
        source: 'feed',
        episodes: 2,
        longestMs: 40 * 60_000,
        open: 1,
        failingAllDay: ['x/missing_account'],
      },
    ],
    handlerErrors: [{ feature: 'cmd:/talk', traceId: 'a1b2c3' }],
  }),
});

export const calmTomori = bot('tomori', {
  status: 'available',
  health: quietHealth({
    warnings: 1,
    upstream: [{ source: 'cwa', episodes: 1, longestMs: 4 * 60_000, open: 0, failingAllDay: [] }],
  }),
});

export const calmKonata = bot('konata', { status: 'available', health: quietHealth() });

const rows = (day: string, counts: Readonly<Record<string, number>>): UsageDayCount[] =>
  Object.entries(counts).map(([feature, count]) => ({
    day,
    feature,
    count,
    kind: feature.startsWith('guild:')
      ? 'baseline'
      : feature.startsWith('auto_reply') || feature.startsWith('preview')
        ? 'response'
        : feature.startsWith('feed') || feature.startsWith('earthquake')
          ? 'broadcast'
          : 'interaction',
  }));

const members = (active: number, users: number, offset = 0): MemberUsageTotal[] =>
  Array.from({ length: Math.max(active, users) }, (_, index) => ({
    member: `m${index + offset}`,
    messages: index < active ? 3 : 0,
    interactions: index < users ? 2 : 0,
  }));

export const guild = (
  botDigest: BotDigest,
  name: string,
  current: Readonly<Record<string, number>>,
  previous: Readonly<Record<string, number>>,
  people: { active: number; users: number; previousUsers?: number },
  days: readonly string[],
  extra: Partial<GuildDigest> = {},
): GuildDigest => ({
  bot: botDigest.bot,
  botName: botDigest.name,
  guildId: `${name.length}00000000000000000`,
  guildName: name,
  stats: computeUsageStats({
    days,
    current: rows(days.at(-1) ?? '', current),
    previous: rows('2000-01-01', previous),
    currentMembers: members(people.active, people.users),
    previousMembers: members(0, people.previousUsers ?? 0, 2),
  }),
  ...extra,
});

/** A digest of `kind` run on 2026-12-07 with every case the cards render. */
export const digestFixture = (kind: OpsDigestKind = 'daily'): DigestData => {
  const period = digestPeriod(kind, '2026-12-07', 'Asia/Taipei');
  const days = period.days;
  return {
    period,
    generatedAtMs: NOW_MS,
    bots: [troubledNijika, calmTomori, calmKonata],
    guilds: [
      guild(
        calmTomori,
        '露露卡的小屋',
        {
          'guild:messages': 400,
          'auto_reply:keyword': 30,
          'preview:twitter': 17,
          'cmd:/fun gay': 40,
        },
        { 'guild:messages': 380, 'auto_reply:keyword': 30, 'cmd:/fun gay': 48 },
        { active: 39, users: 12, previousUsers: 10 },
        days,
      ),
      guild(
        troubledNijika,
        "AC's Room",
        { 'cmd:/talk': 5, 'ctx:Delete message': 1 },
        { 'cmd:/talk': 5 },
        { active: 0, users: 2 },
        days,
      ),
      guild(calmTomori, 'Quiet Place', { 'feed:post:x': 3 }, {}, { active: 0, users: 0 }, days, {
        lastActiveDay: '2026-11-10',
      }),
      guild(calmKonata, 'Empty Hall', {}, {}, { active: 0, users: 0 }, days, {
        lastActiveDay: null,
      }),
      {
        bot: calmKonata.bot,
        botName: calmKonata.name,
        guildId: '900000000000000000',
        guildName: 'Broken DB',
        stats: undefined,
      },
    ],
  };
};
