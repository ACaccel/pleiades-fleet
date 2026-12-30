/**
 * Bot health from its own file logs (`<LOG_DIR>/<botId>/[<guildId>/]<date>.log`,
 * JSON Lines), so the digest sees what happened before a restart without the
 * journal. Files are named by host-local date and records carry UTC `time`:
 * the reader opens the day before and after the period as well and keeps
 * records by `time`. Files are streamed with a byte cap each; only lines that
 * can matter are parsed.
 *
 * What it counts, from the line shapes the bots write:
 *
 * - Restarts: each `ops:bot.online` line. A start preceded by a termination
 *   signal (since the previous start) is a deploy; any other start, including
 *   one after an `uncaughtException`, is unexpected. Downtime is measured from
 *   that signal or exception line; a process killed without a line adds none.
 * - Discord: shard reconnects and resumed sessions.
 * - Errors (error and fatal) by `component`, else `plugin`, else headline;
 *   warnings in total.
 * - Upstream failure episodes from the social-feed and CWA failing/recovered
 *   pairs; a restart ends the episodes it interrupted.
 * - Disabled plugins and handler-boundary errors with their trace ids.
 * - Link-preview proxy answers: the hourly `proxy host report` lines, summed
 *   per source and host. Each line holds the counts since the previous one,
 *   so a restart neither loses nor repeats what was already written.
 */
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { shiftDay } from './period';

const ONLINE_PREFIX = 'ops:bot.online |';
const SIGNAL = 'termination signal received; initiating graceful shutdown';
const UNCAUGHT = 'uncaughtException; initiating graceful shutdown';
const SHARD_RECONNECTING = 'discord shard reconnecting';
const SHARD_RESUMED = 'discord shard resumed its session';
const FEED_FAILING = 'social-feed: timeline fetch failing; retrying every poll';
const FEED_STILL_FAILING = 'social-feed: account still not found; check the subscription';
const FEED_RECOVERED = 'social-feed: timeline fetch recovered';
const CWA_FAILING = 'CWA earthquake report poll failed; retrying every interval';
const CWA_RECOVERED = 'CWA earthquake report poll recovered';
const PLUGIN_DISABLED = 'plugin lifecycle hook threw; plugin disabled';
/** Written by `plugins/social-link-preview/internal/host-report.ts`. */
const PROXY_HOST_REPORT = 'social-link-preview: proxy host report';

const LEVEL_WARN = 40;
const LEVEL_ERROR = 50;

/** Substrings of every line the collector reads; others are skipped unparsed. */
const WANTED = [
  '"level":4',
  '"level":5',
  '"level":6',
  'ops:bot.online',
  'termination signal',
  'discord shard',
  'fetch recovered',
  'poll recovered',
  'proxy host report',
];

export type UpstreamSource = 'cwa' | 'feed';

export interface UpstreamSummary {
  readonly source: UpstreamSource;
  /** Failure episodes overlapping the period. */
  readonly episodes: number;
  readonly longestMs: number;
  /** Episodes still failing when the period ended. */
  readonly open: number;
  /** Sources (feed `platform/account`, or `CWA`) failing for the whole period. */
  readonly failingAllDay: readonly string[];
}

export interface HandlerErrorRef {
  readonly feature: string;
  readonly traceId: string;
}

/** The counters of one proxy host, as the report line carries them. */
const PROXY_COUNTERS = [
  'asked',
  'video',
  'image',
  'weakImage',
  'text',
  'unusable',
  'failed',
  'benched',
  'answerMs',
] as const;

type ProxyCounter = (typeof PROXY_COUNTERS)[number];

/** What one link-preview proxy host answered over the period. */
export type PreviewSourceHealth = {
  /** The link source the host serves: `threads`, `instagram`, ... */
  readonly provider: string;
  readonly host: string;
} & { readonly [K in ProxyCounter]: number };

export interface LogHealth {
  readonly restarts: { readonly deploy: number; readonly unexpected: number };
  /** When each unexpected restart came online, oldest first. */
  readonly unexpectedAtMs: readonly number[];
  readonly downtimeMs: number;
  readonly reconnects: number;
  readonly resumed: number;
  readonly errors: number;
  readonly warnings: number;
  /** Error counts by source, largest first. */
  readonly errorSources: readonly { readonly source: string; readonly count: number }[];
  readonly upstream: readonly UpstreamSummary[];
  readonly disabledPlugins: readonly string[];
  readonly handlerErrors: readonly HandlerErrorRef[];
  /** Proxy hosts in the order the bot reported them, grouped by source. */
  readonly previewSources: readonly PreviewSourceHealth[];
  /** A file exceeded the byte cap and was read only in part. */
  readonly truncated: boolean;
}

export interface LogWindow {
  readonly startMs: number;
  readonly endMs: number;
}

type LifecycleEvent = { readonly at: number; readonly type: 'online' | 'signal' | 'uncaught' };

type UpstreamEvent = {
  readonly at: number;
  readonly source: UpstreamSource;
  readonly key: string;
  readonly label: string;
  readonly type: 'failing' | 'still' | 'recovered';
  readonly durationMs?: number;
};

interface Episode {
  readonly source: UpstreamSource;
  readonly label: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly open: boolean;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

/** Accumulates the records of one bot's logs over one period. */
export class LogHealthCollector {
  private readonly lifecycle: LifecycleEvent[] = [];
  private readonly upstream: UpstreamEvent[] = [];
  private readonly errorSources = new Map<string, number>();
  private readonly disabled = new Set<string>();
  private readonly handlerErrors: HandlerErrorRef[] = [];
  /** Keyed by source, then host; both keep first-seen order. */
  private readonly previewSources = new Map<string, Map<string, Record<ProxyCounter, number>>>();
  private errors = 0;
  private warnings = 0;
  private reconnects = 0;
  private resumed = 0;
  private truncated = false;

  public constructor(private readonly window: LogWindow) {}

  /** Whether a raw line can matter; cheaper than parsing every line. */
  public static wanted(line: string): boolean {
    return WANTED.some((marker) => line.includes(marker));
  }

  public markTruncated(): void {
    this.truncated = true;
  }

  /** Add one parsed record; records without a valid `time` are ignored. */
  public add(record: Readonly<Record<string, unknown>>): void {
    const at = typeof record['time'] === 'string' ? Date.parse(record['time']) : Number.NaN;
    if (Number.isNaN(at)) return;
    const msg = text(record['msg']) ?? '';
    this.addLifecycle(at, msg);
    this.addUpstream(at, msg, record);
    if (msg === PROXY_HOST_REPORT) this.addProxyReport(at, record);
    if (at < this.window.startMs || at >= this.window.endMs) return;
    const level = typeof record['level'] === 'number' ? record['level'] : 0;
    if (level >= LEVEL_ERROR) this.addError(record, msg);
    else if (level >= LEVEL_WARN) this.warnings += 1;
    if (msg === SHARD_RECONNECTING) this.reconnects += 1;
    if (msg === SHARD_RESUMED) this.resumed += 1;
  }

  public result(): LogHealth {
    const { deploy, unexpectedAtMs, downtimeMs } = this.restarts();
    return {
      restarts: { deploy, unexpected: unexpectedAtMs.length },
      unexpectedAtMs,
      downtimeMs,
      reconnects: this.reconnects,
      resumed: this.resumed,
      errors: this.errors,
      warnings: this.warnings,
      errorSources: [...this.errorSources]
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source)),
      upstream: this.upstreamSummaries(),
      disabledPlugins: [...this.disabled].sort(),
      handlerErrors: [...this.handlerErrors],
      previewSources: [...this.previewSources].flatMap(([provider, hosts]) =>
        [...hosts].map(([host, counters]) => ({ provider, host, ...counters })),
      ),
      truncated: this.truncated,
    };
  }

  private addLifecycle(at: number, msg: string): void {
    if (msg.startsWith(ONLINE_PREFIX)) this.lifecycle.push({ at, type: 'online' });
    else if (msg === SIGNAL) this.lifecycle.push({ at, type: 'signal' });
    else if (msg === UNCAUGHT) this.lifecycle.push({ at, type: 'uncaught' });
  }

  private addUpstream(at: number, msg: string, record: Readonly<Record<string, unknown>>): void {
    const durationMs = typeof record['durationMs'] === 'number' ? record['durationMs'] : undefined;
    const withDuration = durationMs === undefined ? {} : { durationMs };
    if (msg === CWA_FAILING || msg === CWA_RECOVERED) {
      const type = msg === CWA_FAILING ? 'failing' : 'recovered';
      this.upstream.push({ at, source: 'cwa', key: 'cwa', label: 'CWA', type });
      return;
    }
    const type =
      msg === FEED_FAILING
        ? 'failing'
        : msg === FEED_STILL_FAILING
          ? 'still'
          : msg === FEED_RECOVERED
            ? 'recovered'
            : undefined;
    if (type === undefined) return;
    const label = `${text(record['platform']) ?? '?'}/${text(record['account']) ?? '?'}`;
    this.upstream.push({ at, source: 'feed', key: label, label, type, ...withDuration });
  }

  /**
   * Sum one report line; a row without a host or with a malformed count is
   * skipped. A line is written after the probes it counts, so it belongs to
   * the period its interval started in (`since`), which keeps the hour before
   * midnight in its own day.
   */
  private addProxyReport(at: number, record: Readonly<Record<string, unknown>>): void {
    const since = typeof record['since'] === 'string' ? Date.parse(record['since']) : Number.NaN;
    const startedAt = Number.isNaN(since) || since > at ? at : since;
    if (startedAt < this.window.startMs || startedAt >= this.window.endMs) return;
    const provider = text(record['provider']);
    const rows = record['hosts'];
    if (provider === undefined || !Array.isArray(rows)) return;
    for (const row of rows as readonly unknown[]) {
      if (typeof row !== 'object' || row === null) continue;
      const fields = row as Readonly<Record<string, unknown>>;
      const host = text(fields['host']);
      if (host === undefined) continue;
      const counts = PROXY_COUNTERS.map((key) => fields[key]);
      if (
        !counts.every((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      ) {
        continue;
      }
      let hosts = this.previewSources.get(provider);
      if (hosts === undefined) {
        hosts = new Map();
        this.previewSources.set(provider, hosts);
      }
      const total =
        hosts.get(host) ??
        (Object.fromEntries(PROXY_COUNTERS.map((key) => [key, 0])) as Record<ProxyCounter, number>);
      PROXY_COUNTERS.forEach((key, i) => {
        total[key] += counts[i] ?? 0;
      });
      hosts.set(host, total);
    }
  }

  private addError(record: Readonly<Record<string, unknown>>, msg: string): void {
    this.errors += 1;
    const source =
      text(record['component']) ?? text(record['plugin']) ?? (msg.length > 0 ? msg : 'other');
    this.errorSources.set(source, (this.errorSources.get(source) ?? 0) + 1);
    if (msg === PLUGIN_DISABLED) this.disabled.add(text(record['plugin']) ?? '?');
    const traceId = text(record['traceId']);
    if (record['component'] === 'router' && traceId !== undefined) {
      this.handlerErrors.push({ feature: text(record['feature']) ?? '?', traceId });
    }
  }

  private restarts(): { deploy: number; unexpectedAtMs: number[]; downtimeMs: number } {
    const events = [...this.lifecycle].sort((a, b) => a.at - b.at);
    let deploy = 0;
    const unexpectedAtMs: number[] = [];
    let downtimeMs = 0;
    let since: LifecycleEvent | undefined;
    for (const event of events) {
      if (event.type !== 'online') {
        since ??= event;
        continue;
      }
      if (event.at >= this.window.startMs && event.at < this.window.endMs) {
        if (since?.type === 'signal') deploy += 1;
        else unexpectedAtMs.push(event.at);
        if (since !== undefined) {
          downtimeMs += event.at - Math.max(since.at, this.window.startMs);
        }
      }
      since = undefined;
    }
    return { deploy, unexpectedAtMs, downtimeMs };
  }

  private episodes(): Episode[] {
    const { startMs, endMs } = this.window;
    const restarts = this.lifecycle
      .filter((event) => event.type === 'online')
      .map((event) => ({ at: event.at, restart: true as const }));
    const events = [...this.upstream, ...restarts].sort((a, b) => a.at - b.at);
    const open = new Map<string, { source: UpstreamSource; label: string; startMs: number }>();
    const episodes: Episode[] = [];
    for (const event of events) {
      if (event.at >= endMs) break;
      if ('restart' in event) {
        for (const episode of open.values()) {
          episodes.push({ ...episode, endMs: event.at, open: false });
        }
        open.clear();
        continue;
      }
      const current = open.get(event.key);
      const startedAt =
        event.durationMs === undefined ? Math.min(event.at, startMs) : event.at - event.durationMs;
      if (event.type === 'failing') {
        if (current === undefined) {
          // A feed outage is reported only once it has lasted a while, so its
          // line carries how long it had been failing by then.
          const reportedStart = event.durationMs === undefined ? event.at : startedAt;
          open.set(event.key, { source: event.source, label: event.label, startMs: reportedStart });
        }
      } else if (event.type === 'still') {
        if (current === undefined) {
          open.set(event.key, { source: event.source, label: event.label, startMs: startedAt });
        }
      } else {
        open.delete(event.key);
        episodes.push({
          source: event.source,
          label: event.label,
          startMs: current?.startMs ?? startedAt,
          endMs: event.at,
          open: false,
        });
      }
    }
    for (const episode of open.values()) episodes.push({ ...episode, endMs, open: true });
    return episodes.filter((episode) => episode.endMs > startMs && episode.startMs < endMs);
  }

  private upstreamSummaries(): UpstreamSummary[] {
    const bySource = new Map<UpstreamSource, Episode[]>();
    for (const episode of this.episodes()) {
      bySource.set(episode.source, [...(bySource.get(episode.source) ?? []), episode]);
    }
    return [...bySource]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([source, episodes]) => ({
        source,
        episodes: episodes.length,
        longestMs: Math.max(...episodes.map((episode) => episode.endMs - episode.startMs)),
        open: episodes.filter((episode) => episode.open).length,
        failingAllDay: [
          ...new Set(
            episodes
              .filter((episode) => episode.open && episode.startMs <= this.window.startMs)
              .map((episode) => episode.label),
          ),
        ].sort(),
      }));
  }
}

export interface LogReadLimits {
  /** Bytes read from one file before the rest is skipped. */
  readonly maxBytesPerFile: number;
  /** Longer lines are skipped unparsed. */
  readonly maxLineLength: number;
}

const DEFAULT_LIMITS: LogReadLimits = {
  maxBytesPerFile: 256 * 1024 * 1024,
  maxLineLength: 64 * 1024,
};

const GUILD_DIR = /^\d+$/;

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';

const readFile = async (
  file: string,
  collector: LogHealthCollector,
  limits: LogReadLimits,
): Promise<void> => {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const opened = new Promise<void>((resolve, reject) => {
    stream.once('open', () => resolve());
    stream.once('error', reject);
  });
  try {
    await opened;
  } catch (error: unknown) {
    if (isMissing(error)) return;
    throw error;
  }
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let bytes = 0;
  try {
    for await (const line of lines) {
      bytes += line.length + 1;
      if (bytes > limits.maxBytesPerFile) {
        collector.markTruncated();
        break;
      }
      if (line.length > limits.maxLineLength || !LogHealthCollector.wanted(line)) continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof record === 'object' && record !== null) {
        collector.add(record as Record<string, unknown>);
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }
};

/**
 * Read one bot's health for `days` from `botDir` (`<LOG_DIR>/<botId>`).
 *
 * @throws the file system error when `botDir` cannot be listed or a file
 *   cannot be read; a missing day file is skipped.
 */
export const readBotLogHealth = async (
  botDir: string,
  days: readonly string[],
  window: LogWindow,
  limits: LogReadLimits = DEFAULT_LIMITS,
): Promise<LogHealth> => {
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined) throw new TypeError('readBotLogHealth: no days');
  const fileDays: string[] = [];
  for (let day = shiftDay(first, -1); day <= shiftDay(last, 1); day = shiftDay(day, 1)) {
    fileDays.push(day);
  }
  const entries = await readdir(botDir, { withFileTypes: true });
  const dirs = [
    botDir,
    ...entries
      .filter((entry) => entry.isDirectory() && GUILD_DIR.test(entry.name))
      .map((entry) => join(botDir, entry.name)),
  ];
  const collector = new LogHealthCollector(window);
  for (const dir of dirs) {
    for (const day of fileDays) await readFile(join(dir, `${day}.log`), collector, limits);
  }
  return collector.result();
};
