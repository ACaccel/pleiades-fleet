/**
 * One-off: import daily interaction counts from a bot's file logs into each
 * guild's `usage_daily`, so usage history starts before live recording.
 *
 * Reads `INTERACTION_CREATE` lines from `<LOG_DIR>/<clientId>/<guildId>/*.log`.
 * Lines written since interactions carry a `feature` use it as is; older
 * lines carry only `command: "/name"` (no subcommand, context menus by their
 * display name) and map to `ctx:<name>` when `<name>` is a context-menu name in
 * the locale catalogs or is not a slash-command name, else to `cmd:/<name>`.
 * Each line counts on its `time`'s day in the usage time zone. Counts only:
 * no member data is read into the result or written.
 *
 * Dry run by default (prints counts, opens no database); `--apply` writes.
 * Idempotent: an imported count only ever raises the stored one, and days
 * the bot already recorded live are skipped (see `UsageRepo.backfillDaily`).
 *
 * Usage (from a checkout, with the bot's environment loaded):
 *   node scripts/runtime.mjs exec ts-node tools/migration/one-off/usage-backfill.ts \
 *     --bot <nijika|tomori|konata> [--log-dir <dir>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] \
 *     [--time-zone <IANA zone>] [--apply]
 */
import { createReadStream } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

import mongoose, { type Connection } from 'mongoose';

import { usageDayOf, usageKindOf } from '../../../src/application/usage';
import { readLogDirectory } from '../../../src/core/config';
import { asGuildId } from '../../../src/core/ids';
import type { GuildConnection } from '../../../src/persistence/connection';
import {
  MongoUsageRepo,
  type UsageCountDelta,
  type UsageRepo,
} from '../../../src/persistence/repositories';
import { usageDailySchema } from '../../../src/persistence/schemas';
import { botEnv, report } from './settings-access';

const BOTS = ['nijika', 'tomori', 'konata'] as const;
const SNOWFLAKE = /^\d{17,20}$/;
const LOG_FILE = /^(\d{4}-\d{2}-\d{2})\.log$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INTERACTION_FEATURE = /^(cmd|ctx|btn|select|modal):./;
/** A slash-command path as old lines wrote it: lowercase ASCII words. */
const SLASH_PATH = /^[a-z0-9_-]+( [a-z0-9_-]+){0,2}$/;
const INTERACTION_EVENT = 'INTERACTION_CREATE';

/**
 * Context-menu display names the catalogs no longer carry. Old log lines name a
 * context menu by the display name registered when they were written, so a
 * renamed menu keeps its previous name here to stay recognised in old logs.
 */
const HISTORIC_CONTEXT_MENU_NAMES: readonly string[] = ['取得用戶頭像連結', '取得表符/貼圖連結'];

/**
 * Context-menu display names in every locale catalog under `localesDir`, plus
 * {@link HISTORIC_CONTEXT_MENU_NAMES}.
 */
export const loadContextMenuNames = async (localesDir: string): Promise<ReadonlySet<string>> => {
  const names = new Set<string>(HISTORIC_CONTEXT_MENU_NAMES);
  for (const entry of await readdir(localesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const catalog: unknown = JSON.parse(
      await readFile(path.join(localesDir, entry.name, 'commands.json'), 'utf8'),
    );
    if (typeof catalog !== 'object' || catalog === null) continue;
    // Only context menus carry a display `name`; slash commands use their id.
    for (const value of Object.values(catalog)) {
      const name = (value as { name?: unknown } | null)?.name;
      if (typeof name === 'string' && name.length > 0) names.add(name);
    }
  }
  return names;
};

/**
 * The feature id of one log record, or `undefined` when it is not an
 * interaction line or names no command.
 */
export const featureOfLogLine = (
  record: Readonly<Record<string, unknown>>,
  contextMenus: ReadonlySet<string>,
): string | undefined => {
  if (record['eventType'] !== INTERACTION_EVENT) return undefined;
  const feature = record['feature'];
  if (typeof feature === 'string') return INTERACTION_FEATURE.test(feature) ? feature : undefined;
  const command = record['command'];
  if (typeof command !== 'string' || !command.startsWith('/') || command.length < 2) {
    return undefined;
  }
  const name = command.slice(1);
  return contextMenus.has(name) || !SLASH_PATH.test(name) ? `ctx:${name}` : `cmd:/${name}`;
};

/** Counts per guild, then per day, then per feature. */
export type UsageCounts = Map<string, Map<string, Map<string, number>>>;

export interface CollectStats {
  readonly files: number;
  readonly interactions: number;
  /** Interaction lines without a usable command or feature. */
  readonly unmapped: number;
  /** Lines that are not JSON or have no valid `time`. */
  readonly unreadable: number;
}

export interface CollectOptions {
  /** `<LOG_DIR>/<clientId>`. */
  readonly botLogDir: string;
  readonly timeZone: string;
  readonly contextMenus: ReadonlySet<string>;
  readonly from?: string;
  readonly to?: string;
}

const shiftDay = (day: string, days: number): string => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + days)).toISOString().slice(0, 10);
};

const increment = (counts: UsageCounts, guildId: string, day: string, feature: string): void => {
  let days = counts.get(guildId);
  if (days === undefined) counts.set(guildId, (days = new Map()));
  let features = days.get(day);
  if (features === undefined) days.set(day, (features = new Map()));
  features.set(feature, (features.get(feature) ?? 0) + 1);
};

/**
 * Count interaction lines under `botLogDir`, streaming one file at a time.
 * Files named for a date more than a day outside `from`..`to` are not read:
 * file dates follow the host zone, which may differ from the usage zone by
 * less than a day.
 */
export const collectUsage = async (
  options: CollectOptions,
): Promise<{ counts: UsageCounts; stats: CollectStats }> => {
  const counts: UsageCounts = new Map();
  const stats = { files: 0, interactions: 0, unmapped: 0, unreadable: 0 };
  const earliest = options.from === undefined ? undefined : shiftDay(options.from, -1);
  const latest = options.to === undefined ? undefined : shiftDay(options.to, 1);
  const inRange = (day: string): boolean =>
    (options.from === undefined || day >= options.from) &&
    (options.to === undefined || day <= options.to);
  const guildDirs = (await readdir(options.botLogDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && SNOWFLAKE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const guildId of guildDirs) {
    const dir = path.join(options.botLogDir, guildId);
    const files = (await readdir(dir)).filter((name) => {
      const match = LOG_FILE.exec(name);
      if (match === null) return false;
      const fileDay = match[1]!;
      return (
        (earliest === undefined || fileDay >= earliest) &&
        (latest === undefined || fileDay <= latest)
      );
    });
    for (const file of files.sort()) {
      stats.files += 1;
      const lines = createInterface({
        input: createReadStream(path.join(dir, file), 'utf8'),
        crlfDelay: Infinity,
      });
      for await (const line of lines) {
        if (!line.includes(INTERACTION_EVENT)) continue;
        let record: Record<string, unknown>;
        try {
          record = JSON.parse(line) as Record<string, unknown>;
        } catch {
          stats.unreadable += 1;
          continue;
        }
        if (record['eventType'] !== INTERACTION_EVENT) continue;
        const at = typeof record['time'] === 'string' ? Date.parse(record['time']) : Number.NaN;
        if (Number.isNaN(at)) {
          stats.unreadable += 1;
          continue;
        }
        const day = usageDayOf(at, options.timeZone);
        if (!inRange(day)) continue;
        stats.interactions += 1;
        const feature = featureOfLogLine(record, options.contextMenus);
        if (feature === undefined) {
          stats.unmapped += 1;
          continue;
        }
        increment(counts, guildId, day, feature);
      }
    }
  }
  return { counts, stats };
};

/** One guild's counts as rows for {@link UsageRepo.backfillDaily}. */
export const rowsOf = (days: ReadonlyMap<string, ReadonlyMap<string, number>>): UsageCountDelta[] =>
  [...days].flatMap(([day, features]) =>
    [...features].map(([feature, count]) => ({
      day,
      feature,
      kind: usageKindOf(feature),
      count,
    })),
  );

/** Human-readable summary of one guild's counts. */
export const describeGuild = (
  guildId: string,
  days: ReadonlyMap<string, ReadonlyMap<string, number>>,
  top = 10,
): string[] => {
  const totals = new Map<string, number>();
  for (const features of days.values()) {
    for (const [feature, count] of features)
      totals.set(feature, (totals.get(feature) ?? 0) + count);
  }
  const sortedDays = [...days.keys()].sort();
  const sum = [...totals.values()].reduce((a, b) => a + b, 0);
  const ranked = [...totals]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, top)
    .map(([feature, count]) => `${feature} ${String(count)}`);
  return [
    `${guildId}: ${String(sortedDays.length)} day(s) ${sortedDays[0] ?? '-'}..${sortedDays.at(-1) ?? '-'}, ` +
      `${String(sum)} interaction(s), ${String(totals.size)} feature(s)`,
    `  ${ranked.join(', ')}`,
  ];
};

/**
 * Write every guild's counts; returns whether every guild succeeded.
 * A failing guild is reported and the rest still run.
 */
export const applyCounts = async (
  botId: string,
  counts: UsageCounts,
  repoFor: (guildId: string) => Promise<UsageRepo>,
): Promise<boolean> => {
  let succeeded = true;
  for (const [guildId, days] of counts) {
    const result = await (await repoFor(guildId)).backfillDaily(botId, rowsOf(days));
    if (!result.ok) {
      succeeded = false;
      report(`${guildId}: failed (${result.error.code}); run again`);
      continue;
    }
    const skipped = result.value.skippedDays;
    report(
      `${guildId}: wrote ${String(result.value.written)} row(s)` +
        (skipped.length === 0 ? '' : `; skipped live day(s) ${skipped.join(', ')}`),
    );
  }
  return succeeded;
};

/**
 * A usage repository on `guildId`'s database that registers only the
 * `usage_daily` model, the one `backfillDaily` reads, and builds its unique
 * index before the first upsert.
 */
export const usageRepoOn = async (connection: Connection, guildId: string): Promise<UsageRepo> => {
  const database = connection.useDb(guildId, { useCache: true });
  const model =
    database.models['UsageDaily'] ?? database.model('UsageDaily', usageDailySchema.clone());
  await model.init();
  const conn = {
    guildId: asGuildId(guildId),
    connection: database,
    models: { UsageDaily: model },
  } as unknown as GuildConnection;
  return new MongoUsageRepo(conn);
};

const isBot = (value: string): value is (typeof BOTS)[number] =>
  (BOTS as readonly string[]).includes(value);

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      bot: { type: 'string' },
      'log-dir': { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      'time-zone': { type: 'string', default: 'Asia/Taipei' },
      apply: { type: 'boolean', default: false },
    },
  });
  const bot = values.bot ?? '';
  if (!isBot(bot)) throw new Error(`--bot must be one of ${BOTS.join(', ')}`);
  for (const day of [values.from, values.to]) {
    if (day !== undefined && !DAY.test(day)) throw new Error(`not a YYYY-MM-DD day: ${day}`);
  }
  const timeZone = values['time-zone'];
  usageDayOf(0, timeZone);
  const env = botEnv(bot);
  const botLogDir = path.join(values['log-dir'] ?? readLogDirectory(), env.CLIENT_ID);
  const contextMenus = await loadContextMenuNames(
    path.resolve(__dirname, '../../../src/i18n/locales'),
  );
  report(
    `${values.apply ? 'Applying' : 'Dry run'}: ${bot} (${env.CLIENT_ID}) from ${botLogDir}, ` +
      `days in ${timeZone}`,
  );
  const { counts, stats } = await collectUsage({
    botLogDir,
    timeZone,
    contextMenus,
    ...(values.from === undefined ? {} : { from: values.from }),
    ...(values.to === undefined ? {} : { to: values.to }),
  });
  for (const [guildId, days] of counts) describeGuild(guildId, days).forEach(report);
  report(
    `Total: ${String(counts.size)} guild(s), ${String(stats.interactions)} interaction(s) ` +
      `in ${String(stats.files)} file(s); ${String(stats.unmapped)} without a command, ` +
      `${String(stats.unreadable)} unreadable line(s) skipped`,
  );
  if (!values.apply) {
    report('Nothing written. Run again with --apply; days recorded live are skipped.');
    return;
  }
  if (env.MONGO_URI === undefined) throw new Error(`MONGO_URI is not set for ${bot}`);
  const connection = await mongoose.createConnection(env.MONGO_URI).asPromise();
  try {
    const repoFor = (guildId: string): Promise<UsageRepo> => usageRepoOn(connection, guildId);
    if (!(await applyCounts(env.CLIENT_ID, counts, repoFor))) process.exitCode = 1;
  } finally {
    await connection.close();
  }
};

if (require.main === module) {
  main().catch((error: unknown) => {
    // last-resort: the tool's only output channel for a fatal error.
    console.error(error);
    process.exitCode = 1;
  });
}
