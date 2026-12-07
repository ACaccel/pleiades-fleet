/**
 * The digest cards (Components V2): the answer first, details after.
 *
 * - Daily: title and comparison basis, a verdict that lists only problems,
 *   bot health (a status mark per bot and one summary line), then usage per
 *   guild sorted by uses, with inactive guilds folded into one line.
 * - Weekly: the verdict with availability, at most three highlights, and
 *   the guild table as an image with the same numbers as small text.
 *
 * Every text is translated; guild names are escaped. The card stays within
 * the 4000-character budget by turning what does not fit into "N more"
 * lines, and never pings (`allowedMentions: { parse: [] }` at send time).
 */
import { ContainerBuilder, MediaGalleryBuilder, escapeMarkdown } from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import { statusMark, type StatusMark } from '../../infra/discord/status-marks';
import { divider, joinWithinLimit, textBlock, V2_MAX_TEXT_LENGTH } from '../../infra/discord/v2';
import { attentionItems, botStatus, type AttentionItem } from './attention';
import { weeksInactive, type BotDigest, type DigestData, type GuildDigest } from './collect';
import type { LogHealth, UpstreamSource } from './log-health';
import type { UsageChange, UsageStats } from './stats';
import type { GuildTableRow } from './table-image';

/** A digest ready to send: one container and its attachments. */
export interface OpsDigestMessage {
  readonly components: readonly ContainerBuilder[];
  readonly files: readonly { readonly name: string; readonly data: Buffer }[];
}

export const TABLE_FILE = 'ops-digest-guilds.png';

const KEY = 'replies:ops_digest';
const BAR_CELLS = 10;
const GUILD_NAME_MAX = 40;
const ATTENTION_MAX_LENGTH = 1200;
const HIGHLIGHTS = 3;
/** Kept free for markup the budget does not count exactly. */
const TEXT_RESERVE = 40;

type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string;

const translate =
  (t: BoundTranslate): Translate =>
  (key, params) =>
    t(`${KEY}.${key}`, params);

const percent = (value: number): string => `${Math.round(value * 100)}%`;

const guildLabel = (name: string): string =>
  escapeMarkdown(name.length > GUILD_NAME_MAX ? `${name.slice(0, GUILD_NAME_MAX - 1)}…` : name);

/** `cmd:/talk` reads `/talk`, `ctx:Name` reads `Name`; other ids as stored. */
export const featureLabel = (feature: string): string => {
  const plain = feature.startsWith('cmd:')
    ? feature.slice(4)
    : feature.startsWith('ctx:')
      ? feature.slice(4)
      : feature;
  return `\`${plain.replaceAll('`', "'")}\``;
};

/** A ten-cell bar of `value` (`0..1`). */
export const reachBar = (value: number): string => {
  const filled = Math.max(0, Math.min(BAR_CELLS, Math.round(value * BAR_CELLS)));
  return `\`${'█'.repeat(filled)}${'░'.repeat(BAR_CELLS - filled)}\``;
};

const changeText = (tr: Translate, change: UsageChange): string =>
  change.kind === 'up' || change.kind === 'down'
    ? tr(`change.${change.kind}`, { percent: change.percent })
    : tr(`change.${change.kind}`);

const duration = (tr: Translate, ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return tr('duration.minutes', { count: minutes });
  const hours = Math.round(ms / 360_000) / 10;
  if (hours < 48) return tr('duration.hours', { count: hours });
  return tr('duration.days', { count: Math.round(hours / 24) });
};

const list = (tr: Translate, items: readonly string[]): string => items.join(tr('separator'));

const periodLabel = (data: DigestData): string => {
  const first = data.period.days[0] ?? '';
  const last = data.period.days.at(-1) ?? '';
  return first === last ? last : `${first} – ${last}`;
};

const header = (tr: Translate, data: DigestData): string =>
  [
    tr(`title.${data.period.kind}`, { period: periodLabel(data) }),
    tr(`subtitle.${data.period.kind}`, { timeZone: data.period.timeZone }),
  ].join('\n');

const attentionText = (tr: Translate, item: AttentionItem): string => {
  switch (item.kind) {
    case 'unexpected_restart':
      return tr('attention.unexpected_restart', { bot: item.bot, count: item.count });
    case 'disabled_plugin':
      return tr('attention.disabled_plugin', {
        bot: item.bot,
        plugins: list(
          tr,
          item.plugins.map((plugin) => `\`${plugin}\``),
        ),
      });
    case 'handler_errors':
      return tr('attention.handler_errors', {
        bot: item.bot,
        count: item.refs.length,
        traces: list(
          tr,
          item.refs
            .slice(0, 3)
            .map((ref) => `${featureLabel(ref.feature)} \`${ref.traceId.replaceAll('`', '')}\``),
        ),
      });
    case 'error_logs':
      return tr('attention.error_logs', {
        bot: item.bot,
        count: item.count,
        sources: list(
          tr,
          item.sources.map(({ source, count }) => `${source} ${count}`),
        ),
      });
    case 'failing_all_day':
      return tr('attention.failing_all_day', {
        bot: item.bot,
        source: tr(`source.${item.source}`),
        accounts: list(
          tr,
          item.accounts.slice(0, 5).map((account) => `\`${account}\``),
        ),
      });
    case 'stale_presence':
      return tr('attention.stale_presence', { bot: item.bot, hours: item.hours });
    case 'usage_unreadable':
      return tr('attention.usage_unreadable', { bot: item.bot, guild: guildLabel(item.guild) });
    default: {
      const unreachable: never = item;
      throw new TypeError(`Unknown attention item ${JSON.stringify(unreachable)}`);
    }
  }
};

const verdictMark = (data: DigestData, items: readonly AttentionItem[]): StatusMark => {
  if (items.length === 0) return 'ok';
  return data.bots.some((bot) => botStatus(bot, data.generatedAtMs) === 'failed')
    ? 'failed'
    : 'warning';
};

const verdict = (
  tr: Translate,
  data: DigestData,
  items: readonly AttentionItem[],
  suffix: string,
): string => {
  const mark = statusMark(verdictMark(data, items));
  if (items.length === 0) return `${tr('verdict.ok', { mark })}${suffix}`;
  const head = `${tr('verdict.attention', { mark, count: items.length })}${suffix}`;
  const quoted = joinWithinLimit(
    items.map((item) => `> ${attentionText(tr, item)}`),
    {
      maxLength: ATTENTION_MAX_LENGTH,
      more: (hidden) => `> ${tr('attention.more', { count: hidden })}`,
    },
  );
  return `${head}\n${quoted}`;
};

const availableHealth = (bots: readonly BotDigest[]): LogHealth[] =>
  bots.flatMap((bot) => (bot.health.status === 'available' ? [bot.health.health] : []));

const healthSummary = (tr: Translate, healths: readonly LogHealth[]): string[] => {
  if (healths.length === 0) return [];
  const total = (pick: (health: LogHealth) => number): number =>
    healths.reduce((sum, health) => sum + pick(health), 0);
  const deploy = total((health) => health.restarts.deploy);
  const unexpected = total((health) => health.restarts.unexpected);
  const errors = total((health) => health.errors);
  const sources = new Map<string, number>();
  for (const health of healths) {
    for (const { source, count } of health.errorSources) {
      sources.set(source, (sources.get(source) ?? 0) + count);
    }
  }
  const topSources = [...sources]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([source, count]) => `${source} ${count}`);
  const lines = [
    tr('health.summary', {
      restarts: deploy + unexpected,
      deploy,
      unexpected,
      errors:
        topSources.length > 0
          ? tr('health.errors_from', { count: errors, sources: list(tr, topSources) })
          : tr('health.errors', { count: errors }),
      warnings: total((health) => health.warnings),
      reconnects: total((health) => health.reconnects),
      resumed: total((health) => health.resumed),
    }),
  ];
  const upstream = new Map<UpstreamSource, { episodes: number; longestMs: number; open: number }>();
  for (const health of healths) {
    for (const entry of health.upstream) {
      const current = upstream.get(entry.source) ?? { episodes: 0, longestMs: 0, open: 0 };
      upstream.set(entry.source, {
        episodes: current.episodes + entry.episodes,
        longestMs: Math.max(current.longestMs, entry.longestMs),
        open: current.open + entry.open,
      });
    }
  }
  if (upstream.size > 0) {
    const parts = [...upstream]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([source, entry]) =>
        tr(entry.open > 0 ? 'upstream.open' : 'upstream.recovered', {
          source: tr(`source.${source}`),
          count: entry.episodes,
          longest: duration(tr, entry.longestMs),
          open: entry.open,
        }),
      );
    lines.push(tr('health.upstream', { list: parts.join(tr('upstream.separator')) }));
  }
  if (healths.some((health) => health.truncated)) lines.push(tr('health.truncated'));
  return lines;
};

const healthSection = (tr: Translate, data: DigestData): string => {
  const marks = data.bots
    .map((bot) => `${statusMark(botStatus(bot, data.generatedAtMs))} **${bot.name}**`)
    .join(' · ');
  const unavailable = new Map<string, string[]>();
  for (const bot of data.bots) {
    if (bot.health.status === 'available') continue;
    unavailable.set(bot.health.reason, [...(unavailable.get(bot.health.reason) ?? []), bot.name]);
  }
  const notes = [...unavailable].map(([reason, bots]) =>
    tr('health.unavailable', { bots: list(tr, bots), reason: tr(`reason.${reason}`) }),
  );
  return [
    tr('section.health'),
    marks,
    ...healthSummary(tr, availableHealth(data.bots)),
    ...notes,
  ].join('\n');
};

const activeGuilds = (data: DigestData): (GuildDigest & { stats: UsageStats })[] =>
  data.guilds
    .filter((guild): guild is GuildDigest & { stats: UsageStats } =>
      guild.stats !== undefined ? !guild.stats.inactive : false,
    )
    .sort(
      (a, b) =>
        b.stats.uses - a.stats.uses ||
        b.stats.messages - a.stats.messages ||
        a.guildName.localeCompare(b.guildName),
    );

const inactiveGuilds = (data: DigestData): GuildDigest[] =>
  data.guilds.filter((guild) => guild.stats?.inactive === true);

const dailyBlock = (tr: Translate, guild: GuildDigest & { stats: UsageStats }): string => {
  const { stats } = guild;
  const change = changeText(tr, stats.change);
  const counts =
    stats.reach === undefined
      ? tr('usage.count_line', { uses: stats.uses, change, users: stats.users })
      : tr('usage.reach_line', {
          bar: reachBar(stats.reach),
          reach: percent(stats.reach),
          users: stats.users,
          active: stats.active,
          uses: stats.uses,
          change,
        });
  const share = stats.share === undefined ? '' : tr('usage.share', { share: percent(stats.share) });
  const lines = [
    tr('usage.guild', { guild: guildLabel(guild.guildName), bot: guild.botName }),
    `${counts}${share}`,
  ];
  if (stats.topFeatures.length > 0) {
    lines.push(
      tr('usage.top', {
        features: stats.topFeatures
          .map((entry) => `${featureLabel(entry.feature)} ${entry.count}`)
          .join(' · '),
      }),
    );
  }
  return lines.join('\n');
};

const inactiveByBot = (tr: Translate, guilds: readonly GuildDigest[]): string | undefined => {
  if (guilds.length === 0) return undefined;
  const counts = new Map<string, number>();
  for (const guild of guilds) counts.set(guild.botName, (counts.get(guild.botName) ?? 0) + 1);
  return tr('usage.inactive', {
    list: list(
      tr,
      [...counts].map(([bot, count]) => tr('usage.inactive_item', { bot, count })),
    ),
  });
};

const textLength = (parts: readonly string[]): number =>
  parts.reduce((sum, part) => sum + part.length, 0);

const container = (accent: number): ContainerBuilder =>
  new ContainerBuilder().setAccentColor(accent);

const dailyAccent = (data: DigestData, items: readonly AttentionItem[]): number => {
  const mark = verdictMark(data, items);
  if (mark === 'failed') return EMBED_COLORS.error;
  return mark === 'warning' ? EMBED_COLORS.warning : EMBED_COLORS.success;
};

/** The daily card. */
export const renderDailyDigest = (data: DigestData, t: BoundTranslate): OpsDigestMessage => {
  const tr = translate(t);
  const items = attentionItems(data);
  const top = header(tr, data);
  const head = verdict(tr, data, items, '');
  const health = healthSection(tr, data);
  const footer = inactiveByBot(tr, inactiveGuilds(data));
  const fixed = [top, head, health, tr('section.usage'), footer ?? ''];
  const budget = V2_MAX_TEXT_LENGTH - textLength(fixed) - TEXT_RESERVE;
  const blocks = activeGuilds(data).map((guild) => dailyBlock(tr, guild));
  const usage = [
    tr('section.usage'),
    blocks.length === 0
      ? tr('usage.none')
      : joinWithinLimit(blocks, {
          maxLength: Math.max(0, budget),
          more: (hidden) => tr('usage.more', { count: hidden }),
        }),
    ...(footer === undefined ? [] : [footer]),
  ].join('\n');
  const card = container(dailyAccent(data, items))
    .addTextDisplayComponents(textBlock(top), textBlock(head))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(health))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(usage));
  return { components: [card], files: [] };
};

/** Mean share of the period each bot with readable logs was up. */
export const availability = (data: DigestData): number | undefined => {
  const healths = availableHealth(data.bots);
  if (healths.length === 0) return undefined;
  const length = data.period.endMs - data.period.startMs;
  const up = healths.map((health) => Math.max(0, 1 - health.downtimeMs / length));
  return up.reduce((sum, value) => sum + value, 0) / up.length;
};

const availabilityText = (value: number): string =>
  value >= 0.99995 ? '100%' : `${(Math.floor(value * 10_000) / 100).toFixed(2)}%`;

const highlights = (
  tr: Translate,
  guilds: readonly (GuildDigest & { stats: UsageStats })[],
): string[] => {
  const candidates: { score: number; line: string }[] = [];
  for (const guild of guilds) {
    const { stats } = guild;
    const names = { guild: guildLabel(guild.guildName), bot: guild.botName };
    const { change } = stats;
    if (
      (change.kind === 'up' || change.kind === 'down') &&
      change.percent >= 20 &&
      Math.max(stats.uses, stats.previousUses) >= 10
    ) {
      candidates.push({
        score: Math.abs(stats.uses - stats.previousUses),
        line: tr(`highlight.${change.kind}`, {
          ...names,
          uses: stats.uses,
          percent: change.percent,
        }),
      });
    }
    for (const feature of stats.newFeatures) {
      if (feature.count < 3) continue;
      candidates.push({
        score: feature.count,
        line: tr('highlight.new_feature', {
          ...names,
          feature: featureLabel(feature.feature),
          count: feature.count,
        }),
      });
    }
  }
  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, HIGHLIGHTS)
    .map((candidate) => candidate.line);
};

/** The rows the weekly table image shows, in card order. */
export const tableRows = (data: DigestData, t: BoundTranslate): GuildTableRow[] => {
  const tr = translate(t);
  return activeGuilds(data).map((guild) => ({
    guild: guild.guildName,
    bot: guild.botName,
    reach: guild.stats.reach,
    retention: guild.stats.retention,
    uses: guild.stats.uses,
    change: changeText(tr, guild.stats.change),
    direction:
      guild.stats.change.kind === 'up' || guild.stats.change.kind === 'new'
        ? 'up'
        : guild.stats.change.kind === 'down'
          ? 'down'
          : 'flat',
    daily: guild.stats.dailyUses,
  }));
};

const weeklyLine = (tr: Translate, guild: GuildDigest & { stats: UsageStats }): string => {
  const none = tr('none');
  const { stats } = guild;
  return tr('weekly.guild_line', {
    guild: guildLabel(guild.guildName),
    bot: guild.botName,
    reach: stats.reach === undefined ? none : percent(stats.reach),
    retention: stats.retention === undefined ? none : percent(stats.retention),
    uses: stats.uses,
    change: changeText(tr, stats.change),
    perUser: stats.perUser === undefined ? none : String(Math.round(stats.perUser * 10) / 10),
  });
};

/** Quiet guilds named in the weekly footer before the rest fold into a count. */
const QUIET_NAMED = 3;
/** Weeks of silence before a guild that was once active is named. */
const QUIET_MIN_WEEKS = 2;

/**
 * The weekly footer stays one short line: guilds that never had a usage row
 * are only counted per bot (they never will unless someone uses the bot),
 * and guilds that went quiet are named, longest quiet first.
 */
const weeklyInactive = (tr: Translate, data: DigestData): string | undefined => {
  const guilds = inactiveGuilds(data);
  if (guilds.length === 0) return undefined;
  const last = data.period.days.at(-1) ?? '';
  const never = new Map<string, number>();
  const quiet: { weeks: number; text: string }[] = [];
  for (const guild of guilds) {
    const weeks =
      typeof guild.lastActiveDay === 'string'
        ? Math.max(1, weeksInactive(guild.lastActiveDay, last))
        : undefined;
    // A guild idle for a single week is ordinary variation, so only longer
    // silences are named; shorter ones are counted with never-active guilds.
    if (weeks === undefined || weeks < QUIET_MIN_WEEKS) {
      never.set(guild.botName, (never.get(guild.botName) ?? 0) + 1);
      continue;
    }
    quiet.push({
      weeks,
      text: tr('weekly.inactive_item', {
        guild: guildLabel(guild.guildName),
        bot: guild.botName,
        weeks,
      }),
    });
  }
  quiet.sort((a, b) => b.weeks - a.weeks);
  const named = list(
    tr,
    quiet.slice(0, QUIET_NAMED).map((entry) => entry.text),
  );
  const parts = [
    ...(never.size === 0
      ? []
      : [
          tr('weekly.inactive_never', {
            list: list(
              tr,
              [...never].map(([bot, count]) => tr('weekly.inactive_never_item', { bot, count })),
            ),
          }),
        ]),
    ...(quiet.length === 0
      ? []
      : [
          tr('weekly.quiet', {
            list:
              quiet.length > QUIET_NAMED
                ? tr('weekly.quiet_more', { list: named, count: quiet.length })
                : named,
          }),
        ]),
  ];
  return `-# ${parts.join(' · ')}`;
};

/**
 * The weekly card; `image` is the guild table PNG, omitted when it could
 * not be drawn (the text lines carry the same numbers).
 */
export const renderWeeklyDigest = (
  data: DigestData,
  t: BoundTranslate,
  image: Buffer | undefined,
): OpsDigestMessage => {
  const tr = translate(t);
  const items = attentionItems(data);
  const up = availability(data);
  const suffix =
    up === undefined ? '' : tr('verdict.availability', { value: availabilityText(up) });
  const top = header(tr, data);
  const head = verdict(tr, data, items, suffix);
  const guilds = activeGuilds(data);
  const notable = highlights(tr, guilds);
  const highlightText = [
    tr('section.highlights'),
    ...(notable.length === 0 ? [tr('highlight.none')] : notable),
  ].join('\n');
  const footer = weeklyInactive(tr, data);
  const fixed = [top, head, highlightText, tr('section.guilds'), footer ?? ''];
  const budget = V2_MAX_TEXT_LENGTH - textLength(fixed) - TEXT_RESERVE;
  const lines = guilds.map((guild) => weeklyLine(tr, guild));
  const fallback = [
    lines.length === 0
      ? tr('usage.none')
      : joinWithinLimit(lines, {
          maxLength: Math.max(0, budget - (footer?.length ?? 0)),
          more: (hidden) => tr('usage.more', { count: hidden }),
        }),
    ...(footer === undefined ? [] : [footer]),
  ].join('\n');
  const card = container(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(top), textBlock(head))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(highlightText))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(tr('section.guilds')));
  const withImage = image !== undefined && guilds.length > 0;
  if (withImage) {
    card.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems((item) =>
        item.setURL(`attachment://${TABLE_FILE}`).setDescription(tr('table.alt')),
      ),
    );
  }
  card.addTextDisplayComponents(textBlock(fallback));
  return {
    components: [card],
    files: withImage ? [{ name: TABLE_FILE, data: image }] : [],
  };
};
