/**
 * The weekly card's two tables as data: translated, formatted rows for the
 * images and the same content as alt text, so the numbers stay readable
 * and searchable without a text copy on the card.
 *
 * - Health: one row per bot in registry order.
 * - Usage: guilds with activity, most interactions first; beyond
 *   {@link USAGE_ROWS_MAX} rows the rest fold into one summed row. Member
 *   measures read `—` when the period has no member data, never 0.
 */
import type { BoundTranslate } from '../../core/i18n';
import type { StatusMark } from '../../infra/discord/status-marks';
import { botStatus } from './attention';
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
import type {
  CellTone,
  HealthTableRow,
  TableCell,
  TableLabels,
  UsageTableLabels,
  UsageTableRow,
} from './table-image';

/** Rows the usage table shows, the folded row included. */
export const USAGE_ROWS_MAX = 8;
/** Discord's limit for a media gallery item's description. */
export const ALT_MAX_LENGTH = 1024;
/** Availability below this reads as a warning. */
const AVAILABILITY_WARNING = 0.99;

export type ActiveGuild = GuildDigest & { readonly stats: UsageStats };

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

/** One usage row before formatting; member measures are `undefined` when unknown. */
export interface UsageRowData {
  readonly guild: string;
  /** `undefined` on the folded row. */
  readonly bot: string | undefined;
  /** Guilds folded into this row; `0` for a single guild. */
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
  guild: guild.guildName,
  bot: guild.botName,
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
const foldRows = (guilds: readonly ActiveGuild[]): UsageRowData => {
  const stats = guilds.map((guild) => guild.stats);
  const reached = stats.filter((entry) => entry.reach !== undefined);
  const reachActive = sumOf(reached.map((entry) => entry.active)) ?? 0;
  const previousUsers = sumOf(stats.map((entry) => entry.previousUsers)) ?? 0;
  const days = Math.max(0, ...stats.map((entry) => entry.dailyUses.length));
  return {
    guild: '',
    bot: undefined,
    folded: guilds.length,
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

/** The usage rows in table order, folding the tail beyond {@link USAGE_ROWS_MAX}. */
export const usageRowData = (data: DigestData): UsageRowData[] => {
  const guilds = activeGuilds(data);
  if (guilds.length <= USAGE_ROWS_MAX) return guilds.map(guildRow);
  const shown = guilds.slice(0, USAGE_ROWS_MAX - 1);
  return [...shown.map(guildRow), foldRows(guilds.slice(USAGE_ROWS_MAX - 1))];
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
      guild: row.folded > 0 ? tr('table.other', { count: row.folded }) : row.guild,
      bot: row.bot,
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
          guild:
            row.bot === undefined
              ? row.guild
              : tr('alt.guild_bot', { guild: row.guild, bot: row.bot }),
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
