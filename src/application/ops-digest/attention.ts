/**
 * What a digest calls out: the problems an operator should act on, and each
 * bot's status mark. Only problems are listed; counts that need no action
 * stay in the summary line and the weekly health table.
 */
import type { StatusMark } from '../../infra/discord/status-marks';
import type { HandlerErrorRef, LogHealth, PreviewSourceHealth, UpstreamSource } from './log-health';
import type { BotDigest, DigestData } from './collect';

/** A bot that has not refreshed its registry entry for this long is reported. */
const STALE_PRESENCE_MS = 48 * 60 * 60 * 1000;

/** Probes a proxy host needs in the period before it is judged; fewer is noise. */
export const PREVIEW_SOURCE_MIN_ASKED = 5;
/** Share of probes without an answer (timeout, 5xx, dropped) that reports a host. */
const PREVIEW_SOURCE_FAILED_SHARE = 0.5;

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
  | {
      /** Proxy hosts of one link source that gave nothing usable or mostly failed. */
      readonly kind: 'preview_source_failing';
      readonly bot: string;
      readonly provider: string;
      readonly hosts: readonly string[];
    }
  | {
      /** No proxy host of a link source gave a usable answer: its links get no preview. */
      readonly kind: 'preview_platform_down';
      readonly bot: string;
      readonly provider: string;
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

/** Answers a preview can be built from. */
export const usableAnswers = (host: PreviewSourceHealth): number =>
  host.video + host.image + host.weakImage + host.text;

/**
 * Whether a proxy host needs replacing: asked often enough to judge, and
 * either nothing it said was usable or half its probes went unanswered.
 */
export const isFailingPreviewSource = (host: PreviewSourceHealth): boolean =>
  host.asked >= PREVIEW_SOURCE_MIN_ASKED &&
  (usableAnswers(host) === 0 || host.failed / host.asked >= PREVIEW_SOURCE_FAILED_SHARE);

/**
 * One item per link source with a problem. A source none of whose hosts gave
 * a usable answer is reported as down, without also naming each host.
 */
const previewSourceItems = (bot: string, health: LogHealth): AttentionItem[] => {
  const byProvider = new Map<string, PreviewSourceHealth[]>();
  for (const host of health.previewSources) {
    byProvider.set(host.provider, [...(byProvider.get(host.provider) ?? []), host]);
  }
  const items: AttentionItem[] = [];
  for (const [provider, hosts] of byProvider) {
    const judged = hosts.some((host) => host.asked >= PREVIEW_SOURCE_MIN_ASKED);
    if (judged && hosts.every((host) => usableAnswers(host) === 0)) {
      items.push({ kind: 'preview_platform_down', bot, provider });
      continue;
    }
    const failing = hosts.filter(isFailingPreviewSource).map((host) => host.host);
    if (failing.length > 0) {
      items.push({ kind: 'preview_source_failing', bot, provider, hosts: failing });
    }
  }
  return items;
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
  items.push(...previewSourceItems(bot.name, health));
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

const FAILED_KINDS: ReadonlySet<AttentionItem['kind']> = new Set([
  'unexpected_restart',
  'disabled_plugin',
  'preview_platform_down',
]);

/**
 * A failed mark for restarts, disabled plugins and a link source without any
 * working proxy; a warning for the rest, including error-level log lines.
 */
export const botStatus = (bot: BotDigest, nowMs: number): StatusMark => {
  const items = botItems(bot, nowMs);
  if (items.some((item) => FAILED_KINDS.has(item.kind))) return 'failed';
  if (items.length > 0) return 'warning';
  return bot.health.status === 'available' ? 'ok' : 'off';
};
