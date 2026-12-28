/**
 * The weekly card's tables as data: translated, formatted rows for the
 * images and the same content as alt text, so the numbers stay readable
 * and searchable without a text copy on the card.
 *
 * - Health: one row per bot in registry order.
 * - Usage: one section per bot in registry order, so each bot's traffic
 *   reads on its own: a total row over every readable guild of the bot
 *   (users counted once across its guilds), then its guilds with activity,
 *   most interactions first; beyond {@link GUILD_ROWS_PER_BOT} rows the rest
 *   fold into one summed row. A bot without a readable guild has no section.
 *   Member measures read `—` when the period has no member data, never 0.
 * - Preview sources: per bot and link source, one row per proxy host in the
 *   order the bot's configuration lists them.
 */
import type { BoundTranslate } from '../../core/i18n';
import type { StatusMark } from '../../infra/discord/status-marks';
import { botStatus, isFailingPreviewSource, usableAnswers } from './attention';
import type { BotDigest, DigestData, GuildDigest } from './collect';
import {
  availabilityText,
  changeDirection,
  changeText,
  list,
  percent,
  translate,
  type Translate,
} from './format';
import { usageChange, type UsageStats } from './stats';
import type { PreviewSourceHealth } from './log-health';
import type {
  CellTone,
  HealthTableRow,
  SourcesTableRow,
  TableCell,
  TableLabels,
  UsageTableLabels,
  UsageTableRow,
} from './table-image';

/** Guild rows each bot's usage section shows, the folded row included. */
export const GUILD_ROWS_PER_BOT = 4;
/** Discord's limit for a media gallery item's description. */
export const ALT_MAX_LENGTH = 1024;
/** Availability below this reads as a warning. */
const AVAILABILITY_WARNING = 0.99;

/** A guild whose usage could be read. */
type ReadGuild = GuildDigest & { readonly stats: UsageStats };

export type ActiveGuild = ReadGuild;

const isRead = (guild: GuildDigest): guild is ReadGuild => guild.stats !== undefined;

/** Guilds with activity, most interactions first. */
export const activeGuilds = (data: DigestData): ActiveGuild[] =>
  data.guilds
    .filter((guild): guild is ActiveGuild =>
      guild.stats !== undefined ? !guild.stats.inactive : false,
    )
    .sort(
      (a, b) =>
        b.stats.uses - a.stats.uses ||
        b.stats.messages - a.stats.messages ||
        a.guildName.localeCompare(b.guildName),
    );

/** Share of the period a bot with readable logs was up; `undefined` without logs. */
export const botAvailability = (bot: BotDigest, data: DigestData): number | undefined => {
  if (bot.health.status !== 'available') return undefined;
  const length = data.period.endMs - data.period.startMs;
  return Math.max(0, 1 - bot.health.health.downtimeMs / length);
};

const capAlt = (text: string): string =>
  text.length <= ALT_MAX_LENGTH ? text : `${text.slice(0, ALT_MAX_LENGTH - 1)}…`;

const cell = (text: string, tone: CellTone = 'normal'): TableCell => ({ text, tone });

const STATUS_TONE: Readonly<Record<StatusMark, CellTone>> = {
  ok: 'ok',
  warning: 'warning',
  failed: 'failed',
  running: 'normal',
  off: 'muted',
};

export interface HealthTable {
  readonly rows: readonly HealthTableRow[];
  readonly labels: TableLabels;
  readonly alt: string;
}

const healthCells = (tr: Translate, bot: BotDigest, data: DigestData): TableCell[] => {
  const none = tr('none');
  if (bot.health.status !== 'available')
    return Array.from({ length: 5 }, () => cell(none, 'muted'));
  const { health } = bot.health;
  const up = botAvailability(bot, data) ?? 1;
  const upstream = health.upstream
    .filter((entry) => entry.episodes > 0)
    .map((entry) =>
      tr('table.upstream_item', {
        source: tr(`table.upstream_source.${entry.source}`),
        count: entry.episodes,
      }),
    );
  return [
    cell(availabilityText(up), up < AVAILABILITY_WARNING ? 'warning' : 'normal'),
    cell(
      tr('table.restarts', {
        total: health.restarts.deploy + health.restarts.unexpected,
        unexpected: health.restarts.unexpected,
      }),
      health.restarts.unexpected > 0 ? 'failed' : health.restarts.deploy > 0 ? 'normal' : 'muted',
    ),
    cell(String(health.errors), health.errors > 0 ? 'warning' : 'muted'),
    cell(String(health.warnings), health.warnings > 0 ? 'normal' : 'muted'),
    upstream.length === 0 ? cell(none, 'muted') : cell(list(tr, upstream), 'warning'),
  ];
};

/** The health table: availability, restarts, errors, warnings and upstream outages per bot. */
export const healthTable = (data: DigestData, t: BoundTranslate): HealthTable => {
  const tr = translate(t);
  const columns = ['bot', 'availability', 'restarts', 'errors', 'warnings', 'upstream'].map((key) =>
    tr(`table.health.${key}`),
  );
  const rows = data.bots.map((bot) => ({
    bot: bot.name,
    status: STATUS_TONE[botStatus(bot, data.generatedAtMs)],
    cells: healthCells(tr, bot, data),
  }));
  const alt = tr('alt.health', {
    rows: rows
      .map((row) => {
        const [availability, restarts, errors, warnings, upstream] = row.cells.map(
          (entry) => entry.text,
        );
        return tr('alt.health_row', {
          bot: row.bot,
          availability: availability ?? '',
          restarts: restarts ?? '',
          errors: errors ?? '',
          warnings: warnings ?? '',
          upstream: upstream ?? '',
        });
      })
      .join(tr('alt.row_separator')),
  });
  return { rows, labels: { columns }, alt: capAlt(alt) };
};

export interface SourcesTable {
  readonly rows: readonly SourcesTableRow[];
  readonly labels: TableLabels;
  readonly alt: string;
}

/** Link sources the digest names; any other id is shown as stored. */
const PREVIEW_SOURCES: ReadonlySet<string> = new Set([
  'twitter',
  'instagram',
  'threads',
  'facebook',
  'reddit',
  'bilibili',
  'pixiv',
]);

/** The display name of a link-preview source id. */
export const previewSourceLabel = (tr: Translate, provider: string): string =>
  PREVIEW_SOURCES.has(provider) ? tr(`preview_source.${provider}`) : provider;

/** Seconds with one decimal: an average over answers, not a measurement. */
const secondsText = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

const sourceCells = (tr: Translate, host: PreviewSourceHealth): TableCell[] => {
  const none = tr('none');
  // Only benched in the period: there is nothing to take a share of.
  if (host.asked === 0) {
    return [cell('0', 'muted'), ...Array.from({ length: 4 }, () => cell(none, 'muted'))];
  }
  const failing = isFailingPreviewSource(host);
  const usable = usableAnswers(host);
  const answered = host.asked - host.failed;
  return [
    cell(String(host.asked)),
    cell(percent(host.video / host.asked), host.video === 0 ? 'muted' : 'normal'),
    cell(percent(usable / host.asked), failing && usable === 0 ? 'failed' : 'normal'),
    cell(
      percent(host.failed / host.asked),
      host.failed === 0 ? 'muted' : failing ? 'failed' : 'warning',
    ),
    answered === 0 ? cell(none, 'muted') : cell(secondsText(host.answerMs / answered)),
  ];
};

/**
 * The link-preview proxy table: per bot and link source, each proxy host with
 * how often it was asked, its share of video, usable and unanswered probes,
 * and its average answer time. `undefined` when no bot reported any host.
 */
export const sourcesTable = (data: DigestData, t: BoundTranslate): SourcesTable | undefined => {
  const tr = translate(t);
  const rows: SourcesTableRow[] = [];
  const altRows: string[] = [];
  for (const bot of data.bots) {
    if (bot.health.status !== 'available') continue;
    let provider: string | undefined;
    for (const host of bot.health.health.previewSources) {
      if (host.provider !== provider) {
        provider = host.provider;
        rows.push({
          kind: 'section',
          name: tr('table.sources_section', {
            bot: bot.name,
            source: previewSourceLabel(tr, provider),
          }),
          cells: [],
        });
      }
      const cells = sourceCells(tr, host);
      rows.push({ kind: 'host', name: host.host, cells });
      const [asked, video, usable, failed, speed] = cells.map((entry) => entry.text);
      altRows.push(
        tr('alt.sources_row', {
          bot: bot.name,
          source: previewSourceLabel(tr, provider),
          host: host.host,
          asked: asked ?? '',
          video: video ?? '',
          usable: usable ?? '',
          failed: failed ?? '',
          speed: speed ?? '',
        }),
      );
    }
  }
  if (rows.length === 0) return undefined;
  const columns = ['host', 'asked', 'video', 'usable', 'failed', 'speed'].map((key) =>
    tr(`table.sources.${key}`),
  );
  return {
    rows,
    labels: { columns },
    alt: capAlt(tr('alt.sources', { rows: altRows.join(tr('alt.row_separator')) })),
  };
};

/** One usage row before formatting; member measures are `undefined` when unknown. */
export interface UsageRowData {
  /** A bot's total, one guild, or several guilds folded into one row. */
  readonly kind: 'bot' | 'guild' | 'folded';
  /** The bot's name on a bot row, the guild's on a guild row; empty on a folded row. */
  readonly name: string;
  /** Guilds folded into this row; `0` otherwise. */
  readonly folded: number;
  readonly active: number | undefined;
  readonly users: number | undefined;
  readonly reach: number | undefined;
  readonly retention: number | undefined;
  readonly uses: number;
  readonly previousUses: number;
  readonly daily: readonly number[];
}

const guildRow = (guild: ActiveGuild): UsageRowData => ({
  kind: 'guild',
  name: guild.guildName,
  folded: 0,
  active: guild.stats.active > 0 ? guild.stats.active : undefined,
  users: guild.stats.hasMembers ? guild.stats.users : undefined,
  reach: guild.stats.reach,
  retention: guild.stats.retention,
  uses: guild.stats.uses,
  previousUses: guild.stats.previousUses,
  daily: guild.stats.dailyUses,
});

const sumOf = (values: readonly number[]): number | undefined =>
  values.length === 0 ? undefined : values.reduce((sum, value) => sum + value, 0);

/** Several guilds as one row: counts summed, ratios recomputed from the sums. */
const foldRows = (stats: readonly UsageStats[]): UsageRowData => {
  const reached = stats.filter((entry) => entry.reach !== undefined);
  const reachActive = sumOf(reached.map((entry) => entry.active)) ?? 0;
  const previousUsers = sumOf(stats.map((entry) => entry.previousUsers)) ?? 0;
  const days = Math.max(0, ...stats.map((entry) => entry.dailyUses.length));
  return {
    kind: 'folded',
    name: '',
    folded: stats.length,
    active: sumOf(stats.filter((entry) => entry.active > 0).map((entry) => entry.active)),
    users: sumOf(stats.filter((entry) => entry.hasMembers).map((entry) => entry.users)),
    reach:
      reachActive > 0
        ? Math.min(1, reached.reduce((sum, entry) => sum + entry.users, 0) / reachActive)
        : undefined,
    retention:
      previousUsers > 0
        ? stats.reduce((sum, entry) => sum + entry.returned, 0) / previousUsers
        : undefined,
    uses: stats.reduce((sum, entry) => sum + entry.uses, 0),
    previousUses: stats.reduce((sum, entry) => sum + entry.previousUses, 0),
    daily: Array.from({ length: days }, (_, day) =>
      stats.reduce((sum, entry) => sum + (entry.dailyUses[day] ?? 0), 0),
    ),
  };
};

/**
 * A bot's total over its readable guilds: counts summed as on a folded row,
 * but users counted once, so a member of two guilds is one user of the bot.
 */
const botRow = (name: string, guilds: readonly ReadGuild[]): UsageRowData => {
  const stats = guilds.map((guild) => guild.stats);
  return {
    ...foldRows(stats),
    kind: 'bot',
    name,
    folded: 0,
    users: stats.some((entry) => entry.hasMembers)
      ? new Set(stats.flatMap((entry) => entry.userIds)).size
      : undefined,
  };
};

/**
 * The usage rows in table order: each bot's total, then its active guilds,
 * folding the tail beyond {@link GUILD_ROWS_PER_BOT}. Empty when no guild of
 * any bot had activity.
 */
export const usageRowData = (data: DigestData): UsageRowData[] => {
  const active = activeGuilds(data);
  if (active.length === 0) return [];
  return data.bots.flatMap((bot) => {
    const read = data.guilds.filter((guild) => guild.bot === bot.bot).filter(isRead);
    if (read.length === 0) return [];
    const mine = active.filter((guild) => guild.bot === bot.bot);
    const guilds =
      mine.length <= GUILD_ROWS_PER_BOT
        ? mine.map(guildRow)
        : [
            ...mine.slice(0, GUILD_ROWS_PER_BOT - 1).map(guildRow),
            foldRows(mine.slice(GUILD_ROWS_PER_BOT - 1).map((guild) => guild.stats)),
          ];
    return [botRow(bot.name, read), ...guilds];
  });
};

export interface UsageTable {
  readonly rows: readonly UsageTableRow[];
  readonly labels: UsageTableLabels;
  readonly alt: string;
}

const optional = (
  tr: Translate,
  value: number | undefined,
  show: (value: number) => string = String,
): string => (value === undefined ? tr('none') : show(value));

/** The usage table, or `undefined` when no guild had activity. */
export const usageTable = (data: DigestData, t: BoundTranslate): UsageTable | undefined => {
  const tr = translate(t);
  const source = usageRowData(data);
  if (source.length === 0) return undefined;
  const columns = ['guild', 'active', 'users', 'reach', 'retention', 'uses', 'daily'].map((key) =>
    tr(`table.usage.${key}`),
  );
  const rows: UsageTableRow[] = source.map((row) => {
    const change = usageChange(row.uses, row.previousUses);
    return {
      kind: row.kind,
      name: row.kind === 'folded' ? tr('table.other', { count: row.folded }) : row.name,
      active: optional(tr, row.active),
      users: optional(tr, row.users),
      reach: row.reach,
      reachText: optional(tr, row.reach, percent),
      retention: optional(tr, row.retention, percent),
      uses: String(row.uses),
      change: changeText(tr, change),
      direction: changeDirection(change),
      daily: row.daily,
      peak: tr('table.peak', { count: Math.max(0, ...row.daily) }),
    };
  });
  const alt = tr('alt.usage', {
    rows: rows
      .map((row) =>
        tr('alt.usage_row', {
          name: row.kind === 'bot' ? tr('alt.bot_total', { bot: row.name }) : row.name,
          active: row.active,
          users: row.users,
          reach: row.reachText,
          retention: row.retention,
          uses: row.uses,
          change: row.change,
          daily: row.daily.join('/'),
        }),
      )
      .join(tr('alt.row_separator')),
  });
  return {
    rows,
    labels: { columns, caption: tr('table.caption') },
    alt: capAlt(alt),
  };
};
