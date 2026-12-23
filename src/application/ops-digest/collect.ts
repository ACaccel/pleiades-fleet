/**
 * Gathers what one digest reports: every bot in the presence registry, its
 * health from its log files, and its usage in each guild it serves. Reads
 * only; bots are named and sorted by personality key. A guild whose usage
 * cannot be read is reported, not hidden, while a registry that cannot be
 * read fails the whole digest.
 */
import { join } from 'node:path';

import type { DatabaseError } from '../../core/errors/external-service-error';
import { logError, type Logger } from '../../core/logger';
import type { Result } from '../../core/result';
import type { BotPresence, UsageReportRepo } from '../../persistence/repositories';
import { readBotLogHealth, type LogHealth } from './log-health';
import { shiftDay, type DigestPeriod } from './period';
import { computeUsageStats, type UsageStats } from './stats';

export interface DigestSources {
  /** The bot presence registry in the usage hub's database. */
  readonly presence: () => Promise<Result<readonly BotPresence[], DatabaseError>>;
  /** Read-only usage of one guild database; may reject when the server is unreachable. */
  readonly usage: (guildId: string) => Promise<UsageReportRepo>;
  /** `LOG_DIR`; `undefined` when this process writes no file logs. */
  readonly logRoot: string | undefined;
  /** Replaces the file reader in tests. */
  readonly readHealth?: typeof readBotLogHealth;
}

type HealthUnavailableReason = 'no_log_dir' | 'logs_off' | 'unreadable';

type BotHealthState =
  | { readonly status: 'available'; readonly health: LogHealth }
  | { readonly status: 'unavailable'; readonly reason: HealthUnavailableReason };

export interface BotDigest {
  readonly bot: string;
  /** How the digest names the bot: its personality key, else its Discord username. */
  readonly name: string;
  readonly updatedAt: Date;
  readonly health: BotHealthState;
}

export interface GuildDigest {
  readonly bot: string;
  /** The owning {@link BotDigest.name}. */
  readonly botName: string;
  readonly guildId: string;
  readonly guildName: string;
  /** `undefined` when the guild's usage could not be read. */
  readonly stats: UsageStats | undefined;
  /**
   * For an inactive guild in a weekly digest: the last day with activity,
   * `null` when there is none.
   */
  readonly lastActiveDay?: string | null;
}

export interface DigestData {
  readonly period: DigestPeriod;
  readonly generatedAtMs: number;
  readonly bots: readonly BotDigest[];
  readonly guilds: readonly GuildDigest[];
}

/** The key operators know a bot by; entries from older releases fall back to the username. */
const displayName = (presence: BotPresence): string => presence.key ?? presence.name;

const unwrap = <T>(result: Result<T, DatabaseError>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const COMPONENT = 'ops-digest';

const readHealthOf = async (
  sources: DigestSources,
  presence: BotPresence,
  period: DigestPeriod,
  logger: Logger | undefined,
): Promise<BotHealthState> => {
  if (sources.logRoot === undefined) return { status: 'unavailable', reason: 'no_log_dir' };
  if (!presence.logDirAvailable) return { status: 'unavailable', reason: 'logs_off' };
  try {
    const read = sources.readHealth ?? readBotLogHealth;
    const health = await read(join(sources.logRoot, presence.bot), period.days, period);
    return { status: 'available', health };
  } catch (error) {
    logError(logger, null, error, {
      component: COMPONENT,
      message: 'bot log health could not be read',
      fields: { bot: presence.bot },
    });
    return { status: 'unavailable', reason: 'unreadable' };
  }
};

const readGuild = async (
  sources: DigestSources,
  presence: BotPresence,
  guild: { readonly id: string; readonly name: string },
  period: DigestPeriod,
  logger: Logger | undefined,
): Promise<GuildDigest> => {
  const base = {
    bot: presence.bot,
    botName: displayName(presence),
    guildId: guild.id,
    guildName: guild.name,
  };
  const first = period.days[0];
  const last = period.days.at(-1);
  const previousFirst = period.previousDays[0];
  const previousLast = period.previousDays.at(-1);
  if (!first || !last || !previousFirst || !previousLast) return { ...base, stats: undefined };
  try {
    const repo = await sources.usage(guild.id);
    const [current, previous, currentMembers, previousMembers] = await Promise.all([
      repo.dailyCounts(presence.bot, first, last).then(unwrap),
      repo.dailyCounts(presence.bot, previousFirst, previousLast).then(unwrap),
      repo.memberTotals(presence.bot, first, last).then(unwrap),
      repo.memberTotals(presence.bot, previousFirst, previousLast).then(unwrap),
    ]);
    const stats = computeUsageStats({
      days: period.days,
      current,
      previous,
      currentMembers,
      previousMembers,
    });
    if (period.kind !== 'weekly' || !stats.inactive) return { ...base, stats };
    const lastActive = unwrap(await repo.lastActiveDay(presence.bot, last));
    return { ...base, stats, lastActiveDay: lastActive ?? null };
  } catch (error) {
    logError(logger, guild.id, error, {
      component: COMPONENT,
      message: 'guild usage could not be read',
      fields: { bot: presence.bot },
    });
    return { ...base, stats: undefined };
  }
};

/**
 * Collect one digest's data. `logger` is told why a bot's health or a
 * guild's usage could not be read; the digest itself only shows that it was not.
 *
 * @throws the registry's `DatabaseError` when it cannot be read, or an
 *   `Error` when it lists no bot.
 */
export const collectDigest = async (
  sources: DigestSources,
  period: DigestPeriod,
  nowMs: number,
  logger?: Logger,
): Promise<DigestData> => {
  const registry = unwrap(await sources.presence());
  if (registry.length === 0) throw new Error('the bot presence registry lists no bot');
  const bots: BotDigest[] = [];
  const guilds: GuildDigest[] = [];
  const ordered = [...registry].sort(
    (a, b) => displayName(a).localeCompare(displayName(b)) || a.bot.localeCompare(b.bot),
  );
  for (const presence of ordered) {
    bots.push({
      bot: presence.bot,
      name: displayName(presence),
      updatedAt: presence.updatedAt,
      health: await readHealthOf(sources, presence, period, logger),
    });
    if (!presence.usageEnabled) continue;
    for (const guild of presence.guilds) {
      guilds.push(await readGuild(sources, presence, guild, period, logger));
    }
  }
  return { period, generatedAtMs: nowMs, bots, guilds };
};

/** Whole weeks between `lastActiveDay` and the period's last day. */
export const weeksInactive = (lastActiveDay: string, periodLast: string): number => {
  let weeks = 0;
  while (shiftDay(lastActiveDay, (weeks + 1) * 7) <= periodLast) weeks += 1;
  return weeks;
};
