/**
 * Digest data for render and attention tests: three bots, one with problems,
 * and guilds covering reach, counts-only, a rise, a drop in users, inactive
 * and unreadable cases. Weekly counts are spread unevenly over the days.
 */
import type { BotDigest, DigestData, GuildDigest } from '../../src/application/ops-digest/collect';
import type { LogHealth, PreviewSourceHealth } from '../../src/application/ops-digest/log-health';
import { digestPeriod } from '../../src/application/ops-digest/period';
import { computeUsageStats } from '../../src/application/ops-digest/stats';
import type { OpsDigestKind } from '../../src/persistence/schemas';
import type { MemberUsageTotal, UsageDayCount } from '../../src/persistence/repositories';

export const NOW_MS = Date.parse('2026-12-07T01:00:00Z');

export const quietHealth = (overrides: Partial<LogHealth> = {}): LogHealth => ({
  restarts: { deploy: 0, unexpected: 0 },
  unexpectedAtMs: [],
  downtimeMs: 0,
  reconnects: 0,
  resumed: 0,
  errors: 0,
  warnings: 0,
  errorSources: [],
  upstream: [],
  disabledPlugins: [],
  handlerErrors: [],
  previewSources: [],
  truncated: false,
  ...overrides,
});

/** One proxy host's weekly counters; a healthy Threads host unless overridden. */
export const previewSource = (
  overrides: Partial<PreviewSourceHealth> = {},
): PreviewSourceHealth => ({
  provider: 'threads',
  host: 'a.example',
  asked: 10,
  video: 6,
  image: 2,
  weakImage: 0,
  text: 1,
  unusable: 1,
  failed: 0,
  benched: 0,
  answerMs: 15_000,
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

const kindOf = (feature: string): UsageDayCount['kind'] =>
  feature.startsWith('guild:')
    ? 'baseline'
    : feature.startsWith('auto_reply') || feature.startsWith('preview')
      ? 'response'
      : feature.startsWith('feed') || feature.startsWith('earthquake')
        ? 'broadcast'
        : 'interaction';

/** Weekday weights that spread a week's counts unevenly, like real use. */
const SPREAD = [1, 2, 1, 3, 2, 4, 3];

/** Each count split over `days` (largest remainder), so daily columns differ. */
const rows = (days: readonly string[], counts: Readonly<Record<string, number>>): UsageDayCount[] =>
  Object.entries(counts).flatMap(([feature, count]) => {
    const weights = days.map((_, index) => SPREAD[index % SPREAD.length] ?? 1);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const shares = weights.map((weight) => (count * weight) / total);
    const parts = shares.map(Math.floor);
    const order = shares
      .map((share, index) => ({ index, rest: share - Math.floor(share) }))
      .sort((a, b) => b.rest - a.rest || a.index - b.index);
    for (
      let left = count - parts.reduce((sum, part) => sum + part, 0), i = 0;
      left > 0;
      left -= 1
    ) {
      const target = order[i++]?.index ?? 0;
      parts[target] = (parts[target] ?? 0) + 1;
    }
    return days.flatMap((day, index) => {
      const part = parts[index] ?? 0;
      return part > 0 ? [{ day, feature, count: part, kind: kindOf(feature) }] : [];
    });
  });

const members = (active: number, users: number, offset = 0): MemberUsageTotal[] =>
  Array.from({ length: Math.max(active, users) }, (_, index) => ({
    member: `m${index + offset}`,
    messages: index < active ? 3 : 0,
    interactions: index < users ? 2 : 0,
  }));

/** A stable snowflake-shaped id per guild name. */
const guildIdOf = (name: string): string =>
  `1${String([...name].reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 1e15, 7)).padStart(17, '0')}`;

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
  guildId: guildIdOf(name),
  guildName: name,
  stats: computeUsageStats({
    days,
    current: rows(days, current),
    previous: rows(['2000-01-01'], previous),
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
      guild(
        troubledNijika,
        'Rising Room',
        { 'cmd:/talk': 70, 'cmd:/roll': 10 },
        { 'cmd:/talk': 50, 'cmd:/roll': 10 },
        { active: 20, users: 8, previousUsers: 6 },
        days,
      ),
      guild(
        calmTomori,
        '小圈圈',
        { 'guild:messages': 60, 'cmd:/fun gay': 9 },
        { 'cmd:/fun gay': 10 },
        { active: 10, users: 2, previousUsers: 4 },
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
