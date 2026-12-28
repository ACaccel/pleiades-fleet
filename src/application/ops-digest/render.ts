/**
 * The digest cards (Components V2), built for a glance: what needs action
 * first, numbers after, no per-guild prose.
 *
 * - Daily: the date with its weekday, a verdict quoting one short line per
 *   action item, then one line per bot: its status mark and its own KPIs.
 * - Weekly: the verdict with availability and action items (with a hint
 *   where the next step is obvious), the health table and the usage table
 *   (one section per bot) as two images whose alt text carries their
 *   numbers, up to three highlights and the inactive-guild footer.
 *
 * Every text is translated; guild names are escaped. The accent follows the
 * verdict. The card stays within the 4000-character budget by folding what
 * does not fit into an "N more" line, and never pings
 * (`allowedMentions: { parse: [] }` at send time).
 */
import { ContainerBuilder, MediaGalleryBuilder, escapeMarkdown } from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import { SUPPORTED_FEED_PLATFORMS } from '../../infra/social-feed';
import { statusMark, type StatusMark } from '../../infra/discord/status-marks';
import { divider, joinWithinLimit, textBlock } from '../../infra/discord/v2';
import { attentionItems, botStatus, type AttentionItem } from './attention';
import { weeksInactive, type DigestData, type GuildDigest } from './collect';
import {
  availabilityText,
  changeText,
  featureLabel,
  guildLabel,
  list,
  translate,
  type Translate,
} from './format';
import type { HandlerErrorRef } from './log-health';
import { minutesOfDay, weekdayOf } from './period';
import { usageChange } from './stats';
import {
  activeGuilds,
  botAvailability,
  healthTable,
  previewSourceLabel,
  sourcesTable,
  usageTable,
  type ActiveGuild,
} from './tables';

/** A digest ready to send: one container and its attachments. */
export interface OpsDigestMessage {
  readonly components: readonly ContainerBuilder[];
  readonly files: readonly { readonly name: string; readonly data: Buffer }[];
}

/** The weekly card's table images; either is absent when it could not be drawn. */
export interface WeeklyImages {
  readonly health?: Buffer | undefined;
  readonly usage?: Buffer | undefined;
  readonly sources?: Buffer | undefined;
}

export const SOURCES_TABLE_FILE = 'ops-digest-sources.png';
export const HEALTH_TABLE_FILE = 'ops-digest-health.png';
export const USAGE_TABLE_FILE = 'ops-digest-usage.png';

const ATTENTION_MAX_LENGTH = 1200;
const HIGHLIGHTS = 3;
const RESTART_TIMES = 3;
const FAILING_ACCOUNTS = 3;
const HANDLER_FEATURES = 2;

const KNOWN_PLATFORMS: ReadonlySet<string> = new Set(SUPPORTED_FEED_PLATFORMS);

const dayParts = (day: string): { month: string; date: string } => ({
  month: day.slice(5, 7),
  date: day.slice(8, 10),
});

const shortDay = (tr: Translate, day: string): string => {
  const { month, date } = dayParts(day);
  return tr('date.short', { month, day: date });
};

const dayWithWeekday = (tr: Translate, day: string): string => {
  const { month, date } = dayParts(day);
  return tr('date.weekday', { month, day: date, weekday: tr(`weekday.${weekdayOf(day)}`) });
};

const clock = (atMs: number, timeZone: string): string => {
  const minutes = minutesOfDay(atMs, timeZone);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
};

const handlerErrorsText = (tr: Translate, refs: readonly HandlerErrorRef[]): string => {
  const latest = new Map<string, string>();
  for (const ref of refs) latest.set(ref.feature, ref.traceId);
  const shown = [...latest].slice(0, HANDLER_FEATURES);
  return tr('attention.handler_errors', {
    features: list(
      tr,
      shown.map(([feature]) => featureLabel(feature)),
    ),
    count: refs.length,
    traces: shown.map(([, traceId]) => `\`${traceId.replaceAll('`', '')}\``).join(' '),
  });
};

/** `x/account` labels grouped by platform: `X 帳號 \`@a\`、\`@b\``. */
const feedAccounts = (tr: Translate, labels: readonly string[]): string => {
  const byPlatform = new Map<string, string[]>();
  for (const label of labels) {
    const slash = label.indexOf('/');
    const platform = slash < 0 ? '?' : label.slice(0, slash);
    const account = (slash < 0 ? label : label.slice(slash + 1)).replaceAll('`', '');
    const shown = platform === 'x' ? `@${account}` : account;
    byPlatform.set(platform, [...(byPlatform.get(platform) ?? []), `\`${shown}\``]);
  }
  return list(
    tr,
    [...byPlatform].map(([platform, accounts]) =>
      tr('feed_accounts', {
        platform: KNOWN_PLATFORMS.has(platform) ? tr(`platform.${platform}`) : platform,
        accounts:
          accounts.length > FAILING_ACCOUNTS
            ? tr('accounts_more', {
                list: list(tr, accounts.slice(0, FAILING_ACCOUNTS)),
                count: accounts.length,
              })
            : list(tr, accounts),
      }),
    ),
  );
};

/** The item's text after the bot name. */
const attentionText = (tr: Translate, data: DigestData, item: AttentionItem): string => {
  const kind = data.period.kind;
  switch (item.kind) {
    case 'unexpected_restart': {
      const times = item.atMs
        .slice(0, RESTART_TIMES)
        .map((atMs) => clock(atMs, data.period.timeZone));
      return kind === 'daily' && times.length > 0
        ? tr('attention.unexpected_restart_at', { count: item.count, times: list(tr, times) })
        : tr('attention.unexpected_restart', { count: item.count });
    }
    case 'disabled_plugin':
      return tr('attention.disabled_plugin', {
        plugins: list(
          tr,
          item.plugins.map((plugin) => `\`${plugin}\``),
        ),
      });
    case 'handler_errors':
      return handlerErrorsText(tr, item.refs);
    case 'error_logs':
      return tr('attention.error_logs', {
        count: item.count,
        sources: list(
          tr,
          item.sources.map(({ source, count }) => `${source} ${count}`),
        ),
      });
    case 'failing_all_day':
      return tr(`attention.failing.${kind}`, {
        what:
          item.source === 'feed' ? feedAccounts(tr, item.accounts) : tr(`source.${item.source}`),
      });
    case 'preview_source_failing':
      return tr('attention.preview_source_failing', {
        source: previewSourceLabel(tr, item.provider),
        hosts: list(
          tr,
          item.hosts.map((host) => `\`${host.replaceAll('`', '')}\``),
        ),
      });
    case 'preview_platform_down':
      return tr(`attention.preview_platform_down.${kind}`, {
        source: previewSourceLabel(tr, item.provider),
      });
    case 'stale_presence':
      return tr('attention.stale_presence', { hours: item.hours });
    case 'usage_unreadable':
      return tr('attention.usage_unreadable', { guild: guildLabel(item.guild) });
    default: {
      const unreachable: never = item;
      throw new TypeError(`Unknown attention item ${JSON.stringify(unreachable)}`);
    }
  }
};

/** The next step for an item whose fix is obvious; `undefined` otherwise. */
const hintKey = (item: AttentionItem): string | undefined => {
  switch (item.kind) {
    case 'unexpected_restart':
      return 'hint.restart';
    case 'disabled_plugin':
      return 'hint.plugin';
    case 'failing_all_day':
      return item.source === 'feed' ? 'hint.feed' : undefined;
    case 'preview_source_failing':
    case 'preview_platform_down':
      return 'hint.preview_source';
    default:
      return undefined;
  }
};

const itemLine = (tr: Translate, data: DigestData, item: AttentionItem): string => {
  const text = attentionText(tr, data, item);
  const hint = data.period.kind === 'weekly' ? hintKey(item) : undefined;
  return tr('item', {
    bot: item.bot,
    text: hint === undefined ? text : tr('with_hint', { text, hint: tr(hint) }),
  });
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
    items.map((item) => `> ${itemLine(tr, data, item)}`),
    {
      maxLength: ATTENTION_MAX_LENGTH,
      more: (hidden) => `> ${tr('attention.more', { count: hidden })}`,
    },
  );
  return `${head}\n${quoted}`;
};

const accent = (data: DigestData, items: readonly AttentionItem[]): number => {
  const mark = verdictMark(data, items);
  if (mark === 'failed') return EMBED_COLORS.error;
  return mark === 'warning' ? EMBED_COLORS.warning : EMBED_COLORS.success;
};

/** Muted lines for bots without health data and for logs read only in part. */
const healthNotes = (tr: Translate, data: DigestData): string[] => {
  const unavailable = new Map<string, string[]>();
  let truncated = false;
  for (const bot of data.bots) {
    if (bot.health.status === 'available') {
      truncated ||= bot.health.health.truncated;
      continue;
    }
    unavailable.set(bot.health.reason, [...(unavailable.get(bot.health.reason) ?? []), bot.name]);
  }
  return [
    ...[...unavailable].map(([reason, bots]) =>
      tr('health.unavailable', { bots: list(tr, bots), reason: tr(`reason.${reason}`) }),
    ),
    ...(truncated ? [tr('health.truncated')] : []),
  ];
};

/** One bot's daily KPIs. */
export interface BotKpis {
  readonly bot: string;
  readonly mark: StatusMark;
  /** `undefined` when the bot lists no guild for usage (usage off). */
  readonly usage:
    | {
        readonly uses: number;
        readonly previousUses: number;
        /** Distinct members across the bot's guilds; `undefined` without member data. */
        readonly users: number | undefined;
        readonly activeGuilds: number;
        readonly guilds: number;
      }
    | undefined;
  /** Error-level lines; `undefined` when the bot's logs were not readable. */
  readonly errors: number | undefined;
}

/** Each bot's KPIs in registry order; a guild whose usage could not be read counts only in `guilds`. */
export const botKpis = (data: DigestData): BotKpis[] => {
  const active = activeGuilds(data);
  return data.bots.map((bot) => {
    const guilds = data.guilds.filter((guild) => guild.bot === bot.bot);
    const read = guilds.flatMap((guild) => (guild.stats === undefined ? [] : [guild.stats]));
    return {
      bot: bot.name,
      mark: botStatus(bot, data.generatedAtMs),
      usage:
        guilds.length === 0
          ? undefined
          : {
              uses: read.reduce((sum, stats) => sum + stats.uses, 0),
              previousUses: read.reduce((sum, stats) => sum + stats.previousUses, 0),
              users: read.some((stats) => stats.hasMembers)
                ? new Set(read.flatMap((stats) => stats.userIds)).size
                : undefined,
              activeGuilds: active.filter((guild) => guild.bot === bot.bot).length,
              guilds: guilds.length,
            },
      errors: bot.health.status === 'available' ? bot.health.health.errors : undefined,
    };
  });
};

const kpiLine = (tr: Translate, kpis: BotKpis): string => {
  const none = tr('none');
  const head = { mark: statusMark(kpis.mark), bot: kpis.bot, errors: kpis.errors ?? none };
  const { usage } = kpis;
  if (usage === undefined) return tr('kpi_no_usage', head);
  return tr('kpi', {
    ...head,
    uses: usage.uses,
    change: changeText(tr, usageChange(usage.uses, usage.previousUses)),
    users: usage.users ?? none,
    active: usage.activeGuilds,
    total: usage.guilds,
  });
};

/** The daily card. */
export const renderDailyDigest = (data: DigestData, t: BoundTranslate): OpsDigestMessage => {
  const tr = translate(t);
  const items = attentionItems(data);
  const title = tr('title.daily', { date: dayWithWeekday(tr, data.period.days.at(-1) ?? '') });
  const status = [...botKpis(data).map((kpis) => kpiLine(tr, kpis)), ...healthNotes(tr, data)].join(
    '\n',
  );
  const card = new ContainerBuilder()
    .setAccentColor(accent(data, items))
    .addTextDisplayComponents(textBlock(title), textBlock(verdict(tr, data, items, '')))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(status));
  return { components: [card], files: [] };
};

/** Mean share of the period each bot with readable logs was up. */
export const availability = (data: DigestData): number | undefined => {
  const up = data.bots.flatMap((bot) => {
    const value = botAvailability(bot, data);
    return value === undefined ? [] : [value];
  });
  if (up.length === 0) return undefined;
  return up.reduce((sum, value) => sum + value, 0) / up.length;
};

/** Thresholds a change must pass to be a highlight. */
const RISE_FALL_PERCENT = 20;
const RISE_FALL_MIN_USES = 10;
const FEATURE_RISE_MIN_USES = 5;
const USERS_DROP_MIN = 2;
const USERS_DROP_RATIO = 0.7;
const NEW_FEATURE_MIN_USES = 3;

interface Candidate {
  readonly score: number;
  readonly line: string;
}

/** The feature whose uses grew most, when it grew by a highlight's margin. */
const risingFeature = (
  guild: ActiveGuild,
): { feature: string; percent: number; delta: number } | undefined => {
  let best: { feature: string; percent: number; delta: number } | undefined;
  for (const entry of guild.stats.features) {
    if (entry.previous === 0 || entry.count < FEATURE_RISE_MIN_USES) continue;
    const change = usageChange(entry.count, entry.previous);
    if (change.kind !== 'up' || change.percent < RISE_FALL_PERCENT) continue;
    const delta = entry.count - entry.previous;
    if (best === undefined || delta > best.delta) {
      best = { feature: entry.feature, percent: change.percent, delta };
    }
  }
  return best;
};

const guildCandidates = (tr: Translate, guild: ActiveGuild, name: string): Candidate[] => {
  const { stats } = guild;
  const { change } = stats;
  const significant =
    (change.kind === 'up' || change.kind === 'down') &&
    change.percent >= RISE_FALL_PERCENT &&
    Math.max(stats.uses, stats.previousUses) >= RISE_FALL_MIN_USES;
  const usersDropped =
    stats.hasMembers &&
    stats.previousUsers - stats.users >= USERS_DROP_MIN &&
    stats.users <= stats.previousUsers * USERS_DROP_RATIO;
  const usersText = tr('highlight.users', { previous: stats.previousUsers, users: stats.users });
  const score = Math.abs(stats.uses - stats.previousUses);
  if (significant && change.kind === 'up') {
    const feature = risingFeature(guild);
    // A feature that grew by the guild's own margin adds nothing to the line.
    const featureText =
      feature === undefined || feature.percent === change.percent
        ? ''
        : tr('highlight.feature_up', {
            feature: featureLabel(feature.feature),
            percent: feature.percent,
          });
    return [
      {
        score,
        line: tr('highlight.up', { guild: name, percent: change.percent, feature: featureText }),
      },
    ];
  }
  if (significant && change.kind === 'down') {
    return [
      {
        score,
        line: tr('highlight.down', {
          guild: name,
          percent: change.percent,
          users: usersDropped ? tr('highlight.users_suffix', { users: usersText }) : '',
        }),
      },
    ];
  }
  if (usersDropped) {
    const lost = stats.previousUsers - stats.users;
    return [
      {
        score: lost * Math.max(1, stats.perUser ?? 1),
        line: tr('highlight.users_down', { guild: name, users: usersText }),
      },
    ];
  }
  return [];
};

/** Features used this week in some guild and in none the week before. */
const newFeatureCandidates = (tr: Translate, guilds: readonly ActiveGuild[]): Candidate[] => {
  const totals = new Map<string, { count: number; seenBefore: boolean }>();
  for (const guild of guilds) {
    for (const entry of guild.stats.features) {
      const current = totals.get(entry.feature) ?? { count: 0, seenBefore: false };
      totals.set(entry.feature, {
        count: current.count + entry.count,
        seenBefore: current.seenBefore || entry.previous > 0,
      });
    }
  }
  return [...totals]
    .filter(([, entry]) => !entry.seenBefore && entry.count >= NEW_FEATURE_MIN_USES)
    .map(([feature, entry]) => ({
      score: entry.count,
      line: tr('highlight.new_feature', { feature: featureLabel(feature), count: entry.count }),
    }));
};

const highlights = (tr: Translate, guilds: readonly ActiveGuild[]): string[] => {
  const names = new Map<string, number>();
  for (const guild of guilds) names.set(guild.guildName, (names.get(guild.guildName) ?? 0) + 1);
  const candidates = [
    ...guilds.flatMap((guild) =>
      guildCandidates(
        tr,
        guild,
        (names.get(guild.guildName) ?? 0) > 1
          ? tr('highlight.guild_bot', { guild: guildLabel(guild.guildName), bot: guild.botName })
          : guildLabel(guild.guildName),
      ),
    ),
    ...newFeatureCandidates(tr, guilds),
  ];
  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, HIGHLIGHTS)
    .map((candidate) => candidate.line);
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
  const guilds: GuildDigest[] = data.guilds.filter((guild) => guild.stats?.inactive === true);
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

const gallery = (file: string, alt: string): MediaGalleryBuilder =>
  new MediaGalleryBuilder().addItems((item) =>
    item.setURL(`attachment://${file}`).setDescription(alt),
  );

/**
 * The weekly card. A table whose image could not be drawn falls back to its
 * alt text as one muted line, so the numbers still reach the operator.
 */
export const renderWeeklyDigest = (
  data: DigestData,
  t: BoundTranslate,
  images: WeeklyImages,
): OpsDigestMessage => {
  const tr = translate(t);
  const items = attentionItems(data);
  const up = availability(data);
  const suffix =
    up === undefined ? '' : tr('verdict.availability', { value: availabilityText(up) });
  const first = data.period.days[0] ?? '';
  const last = data.period.days.at(-1) ?? '';
  const title = [
    tr('title.weekly', {
      period: tr('date.range', { first: shortDay(tr, first), last: shortDay(tr, last) }),
    }),
    tr('subtitle.weekly'),
  ].join('\n');
  const files: { name: string; data: Buffer }[] = [];
  const card = new ContainerBuilder()
    .setAccentColor(accent(data, items))
    .addTextDisplayComponents(textBlock(title), textBlock(verdict(tr, data, items, suffix)))
    .addSeparatorComponents(divider());

  const health = healthTable(data, t);
  const notes = healthNotes(tr, data);
  card.addTextDisplayComponents(textBlock(tr('section.health')));
  if (images.health === undefined) {
    card.addTextDisplayComponents(
      textBlock([`-# ${escapeMarkdown(health.alt)}`, ...notes].join('\n')),
    );
  } else {
    card.addMediaGalleryComponents(gallery(HEALTH_TABLE_FILE, health.alt));
    files.push({ name: HEALTH_TABLE_FILE, data: images.health });
    if (notes.length > 0) card.addTextDisplayComponents(textBlock(notes.join('\n')));
  }

  // Shown only when a bot reported proxy answers: older logs carry none.
  const sources = sourcesTable(data, t);
  if (sources !== undefined) {
    card.addTextDisplayComponents(textBlock(tr('section.sources')));
    if (images.sources === undefined) {
      card.addTextDisplayComponents(textBlock(`-# ${escapeMarkdown(sources.alt)}`));
    } else {
      card.addMediaGalleryComponents(gallery(SOURCES_TABLE_FILE, sources.alt));
      files.push({ name: SOURCES_TABLE_FILE, data: images.sources });
    }
  }

  const usage = usageTable(data, t);
  card.addTextDisplayComponents(textBlock(tr('section.usage')));
  if (usage === undefined) {
    card.addTextDisplayComponents(textBlock(tr('usage.none')));
  } else if (images.usage === undefined) {
    card.addTextDisplayComponents(textBlock(`-# ${escapeMarkdown(usage.alt)}`));
  } else {
    card.addMediaGalleryComponents(gallery(USAGE_TABLE_FILE, usage.alt));
    files.push({ name: USAGE_TABLE_FILE, data: images.usage });
  }

  const notable = highlights(tr, activeGuilds(data));
  const footer = weeklyInactive(tr, data);
  const closing = [
    ...(notable.length === 0 ? [] : [tr('section.highlights'), ...notable]),
    ...(footer === undefined ? [] : [footer]),
  ];
  if (closing.length > 0) {
    card.addSeparatorComponents(divider()).addTextDisplayComponents(textBlock(closing.join('\n')));
  }
  return { components: [card], files };
};
