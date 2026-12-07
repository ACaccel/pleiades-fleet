/**
 * What a digest calls out: the problems an operator should act on, and each
 * bot's status mark. Only problems are listed; counts that need no action
 * stay in the summary line and the weekly health table.
 */
import type { StatusMark } from '../../infra/discord/status-marks';
import type { HandlerErrorRef, LogHealth, UpstreamSource } from './log-health';
import type { BotDigest, DigestData } from './collect';

/** A bot that has not refreshed its registry entry for this long is reported. */
const STALE_PRESENCE_MS = 48 * 60 * 60 * 1000;

export type AttentionItem =
  | {
      readonly kind: 'unexpected_restart';
      readonly bot: string;
      readonly count: number;
      /** When each restart came online; may be shorter than `count` in old data. */
      readonly atMs: readonly number[];
    }
  | { readonly kind: 'disabled_plugin'; readonly bot: string; readonly plugins: readonly string[] }
  | {
      readonly kind: 'handler_errors';
      readonly bot: string;
      readonly refs: readonly HandlerErrorRef[];
    }
  | {
      readonly kind: 'error_logs';
      readonly bot: string;
      readonly count: number;
      readonly sources: readonly { readonly source: string; readonly count: number }[];
    }
  | {
      readonly kind: 'failing_all_day';
      readonly bot: string;
      readonly source: UpstreamSource;
      readonly accounts: readonly string[];
    }
  | { readonly kind: 'stale_presence'; readonly bot: string; readonly hours: number }
  | { readonly kind: 'usage_unreadable'; readonly bot: string; readonly guild: string };

/** Components listed on an error item. */
const ERROR_SOURCES_SHOWN = 3;

/**
 * Error-level lines the handler-errors item does not already cover. A handler
 * error is a `router` line with a trace id and is listed with that id, so each
 * is taken out of the count and out of the `router` source; other `router`
 * lines stay. `undefined` when nothing remains.
 */
const logErrors = (
  health: LogHealth,
): { count: number; sources: { source: string; count: number }[] } | undefined => {
  const covered = health.handlerErrors.length;
  const count = health.errors - covered;
  if (count <= 0) return undefined;
  const sources = health.errorSources
    .map((entry) =>
      entry.source === 'router' ? { ...entry, count: entry.count - covered } : { ...entry },
    )
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  return { count, sources: sources.slice(0, ERROR_SOURCES_SHOWN) };
};

const botItems = (bot: BotDigest, nowMs: number): AttentionItem[] => {
  const items: AttentionItem[] = [];
  const ageMs = nowMs - bot.updatedAt.getTime();
  if (ageMs > STALE_PRESENCE_MS) {
    items.push({ kind: 'stale_presence', bot: bot.name, hours: Math.floor(ageMs / 3_600_000) });
  }
  if (bot.health.status !== 'available') return items;
  const { health } = bot.health;
  if (health.restarts.unexpected > 0) {
    items.push({
      kind: 'unexpected_restart',
      bot: bot.name,
      count: health.restarts.unexpected,
      atMs: health.unexpectedAtMs,
    });
  }
  if (health.disabledPlugins.length > 0) {
    items.push({ kind: 'disabled_plugin', bot: bot.name, plugins: health.disabledPlugins });
  }
  if (health.handlerErrors.length > 0) {
    items.push({ kind: 'handler_errors', bot: bot.name, refs: health.handlerErrors });
  }
  const errors = logErrors(health);
  if (errors !== undefined) items.push({ kind: 'error_logs', bot: bot.name, ...errors });
  for (const upstream of health.upstream) {
    if (upstream.failingAllDay.length === 0) continue;
    items.push({
      kind: 'failing_all_day',
      bot: bot.name,
      source: upstream.source,
      accounts: upstream.failingAllDay,
    });
  }
  return items;
};

/** Every problem in the digest, by bot in registry order, then unreadable guilds. */
export const attentionItems = (data: DigestData): readonly AttentionItem[] => [
  ...data.bots.flatMap((bot) => botItems(bot, data.generatedAtMs)),
  ...data.guilds
    .filter((guild) => guild.stats === undefined)
    .map((guild) => ({
      kind: 'usage_unreadable' as const,
      bot: guild.botName,
      guild: guild.guildName,
    })),
];

/**
 * A failed mark for restarts and disabled plugins, a warning for the rest,
 * including error-level log lines.
 */
export const botStatus = (bot: BotDigest, nowMs: number): StatusMark => {
  const items = botItems(bot, nowMs);
  if (items.some((item) => item.kind === 'unexpected_restart' || item.kind === 'disabled_plugin')) {
    return 'failed';
  }
  if (items.length > 0) return 'warning';
  return bot.health.status === 'available' ? 'ok' : 'off';
};
