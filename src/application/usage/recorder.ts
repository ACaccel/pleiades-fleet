/**
 * Usage recorder: counts feature uses and member activity in memory and
 * writes them to each guild's database in one batch per minute, so a
 * message or interaction never waits on, or fails because of, MongoDB.
 *
 * A failed flush drops that minute's counters rather than retrying them:
 * usage is a statistic, and an unbounded buffer during a database outage
 * would cost more than the gap. The first failure of a streak logs a warning
 * and the recovery logs the dropped count, so an outage is two lines.
 */
import { toError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { Clock } from '../../core/time';
import type { UsageKind } from '../../persistence/schemas';
import type { MemberUsageDelta, UsageCountDelta, UsageRepo } from '../../persistence/repositories';
import { UsageDayCache, usageDayEndMs } from './day';
import { GUILD_MESSAGES_FEATURE, usageKindOf, type UsageFeature } from './features';

/** What features and plugins call; every method returns at once and never throws. */
export interface UsageRecorder {
  /**
   * Count one use of `feature` in `guildId`. `memberId` names the member
   * who triggered it, counted as one use of the bot for that member;
   * broadcasts pass none.
   */
  record(guildId: string, feature: UsageFeature, memberId?: string): void;
  /** Count one human message by `memberId` in `guildId`. */
  recordMessage(guildId: string, memberId: string): void;
}

/** The recorder of a bot that does not record usage. */
export const NOOP_USAGE_RECORDER: UsageRecorder = {
  record: () => undefined,
  recordMessage: () => undefined,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FLUSH_INTERVAL_MS = 60_000;
const DEFAULT_SHUTDOWN_FLUSH_MS = 5_000;

export interface BufferedUsageRecorderDeps {
  /** Discord client id, stored on every row. */
  readonly botId: string;
  readonly timeZone: string;
  readonly memberRetentionDays: number;
  /** The guild's usage repository; `undefined` while its database is unavailable. */
  readonly repo: (guildId: string) => UsageRepo | undefined;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly flushIntervalMs?: number;
}

interface FeatureCount {
  readonly day: string;
  readonly feature: string;
  readonly kind: UsageKind;
  count: number;
}

interface MemberCount {
  readonly day: string;
  readonly member: string;
  messages: number;
  interactions: number;
}

interface GuildBuffer {
  readonly features: Map<string, FeatureCount>;
  readonly members: Map<string, MemberCount>;
}

const keyOf = (day: string, id: string): string => `${day}\u0000${id}`;

export class BufferedUsageRecorder implements UsageRecorder {
  private buffers = new Map<string, GuildBuffer>();
  private readonly days: UsageDayCache;
  private timer: ReturnType<typeof setInterval> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private flushing = false;
  private failing = false;
  private droppedEvents = 0;

  public constructor(private readonly deps: BufferedUsageRecorderDeps) {
    this.days = new UsageDayCache(deps.timeZone);
  }

  public record(guildId: string, feature: UsageFeature, memberId?: string): void {
    try {
      const kind = usageKindOf(feature);
      const day = this.days.dayOf(this.deps.clock.now());
      this.countFeature(guildId, day, feature, kind);
      if (memberId !== undefined) this.countMember(guildId, day, memberId).interactions += 1;
    } catch (err: unknown) {
      this.deps.logger.debug({ err: toError(err), feature }, 'usage: event not counted');
    }
  }

  public recordMessage(guildId: string, memberId: string): void {
    try {
      const day = this.days.dayOf(this.deps.clock.now());
      this.countFeature(guildId, day, GUILD_MESSAGES_FEATURE, 'baseline');
      this.countMember(guildId, day, memberId).messages += 1;
    } catch (err: unknown) {
      this.deps.logger.debug({ err: toError(err) }, 'usage: message not counted');
    }
  }

  /** Flush every minute until {@link stop}; the timer never keeps the process alive. */
  public start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      if (!this.flushing) void this.flush();
    }, this.deps.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
    this.timer.unref();
  }

  /**
   * Write everything counted so far. Flushes run one at a time; the
   * returned promise never rejects.
   */
  public flush(): Promise<void> {
    const run = this.queue
      .then(() => this.flushOnce())
      .catch((err: unknown) => {
        this.deps.logger.warn({ err: toError(err) }, 'usage: flush aborted');
      });
    this.queue = run;
    return run;
  }

  /** Stop the timer and flush what is left, waiting at most `timeoutMs`. */
  public async stop(timeoutMs: number = DEFAULT_SHUTDOWN_FLUSH_MS): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'expired'>((resolve) => {
      deadline = setTimeout(() => resolve('expired'), timeoutMs);
    });
    const outcome = await Promise.race([this.flush().then(() => 'flushed' as const), expired]);
    clearTimeout(deadline);
    if (outcome === 'expired') {
      this.deps.logger.warn({ timeoutMs }, 'usage: final flush did not finish before shutdown');
    }
  }

  private bufferOf(guildId: string): GuildBuffer {
    let buffer = this.buffers.get(guildId);
    if (buffer === undefined) {
      buffer = { features: new Map(), members: new Map() };
      this.buffers.set(guildId, buffer);
    }
    return buffer;
  }

  private countFeature(guildId: string, day: string, feature: string, kind: UsageKind): void {
    const features = this.bufferOf(guildId).features;
    const key = keyOf(day, feature);
    const existing = features.get(key);
    if (existing === undefined) features.set(key, { day, feature, kind, count: 1 });
    else existing.count += 1;
  }

  private countMember(guildId: string, day: string, member: string): MemberCount {
    const members = this.bufferOf(guildId).members;
    const key = keyOf(day, member);
    let entry = members.get(key);
    if (entry === undefined) {
      entry = { day, member, messages: 0, interactions: 0 };
      members.set(key, entry);
    }
    return entry;
  }

  private async flushOnce(): Promise<void> {
    const buffers = this.buffers;
    if (buffers.size === 0) return;
    this.buffers = new Map();
    this.flushing = true;
    try {
      const outcomes = await Promise.all(
        [...buffers].map(([guildId, buffer]) => this.flushGuild(guildId, buffer)),
      );
      const failures = outcomes.filter((outcome) => outcome.dropped > 0);
      const dropped = failures.reduce((sum, outcome) => sum + outcome.dropped, 0);
      if (failures.length > 0) {
        this.droppedEvents += dropped;
        if (!this.failing) {
          this.failing = true;
          this.deps.logger.warn(
            {
              guilds: failures.map((outcome) => outcome.guildId),
              err: failures.find((outcome) => outcome.error !== undefined)?.error,
            },
            'usage: flush failed; dropping counters until the database recovers',
          );
        }
      } else if (this.failing) {
        this.deps.logger.info(
          { dropped: this.droppedEvents },
          'usage: flush recovered; counters are written again',
        );
        this.failing = false;
        this.droppedEvents = 0;
      }
    } finally {
      this.flushing = false;
    }
  }

  private async flushGuild(
    guildId: string,
    buffer: GuildBuffer,
  ): Promise<{ guildId: string; dropped: number; error?: Error }> {
    const dropped = [...buffer.features.values()].reduce((sum, row) => sum + row.count, 0);
    try {
      const daily: UsageCountDelta[] = [...buffer.features.values()].map(
        ({ day, feature, kind, count }) => ({ day, feature, kind, count }),
      );
      const retentionMs = this.deps.memberRetentionDays * DAY_MS;
      const expiries = new Map<string, Date>();
      const expiryOf = (day: string): Date => {
        let at = expiries.get(day);
        if (at === undefined) {
          at = new Date(usageDayEndMs(day, this.deps.timeZone) + retentionMs);
          expiries.set(day, at);
        }
        return at;
      };
      const members: MemberUsageDelta[] = [...buffer.members.values()].map((entry) => ({
        day: entry.day,
        member: entry.member,
        messages: entry.messages,
        interactions: entry.interactions,
        expiresAt: expiryOf(entry.day),
      }));
      const repo = this.deps.repo(guildId);
      if (repo === undefined) return { guildId, dropped };
      const counts = await repo.addDailyCounts(this.deps.botId, daily);
      if (!counts.ok) return { guildId, dropped, error: counts.error };
      const activity = await repo.addMemberCounts(this.deps.botId, members);
      if (!activity.ok) return { guildId, dropped, error: activity.error };
      return { guildId, dropped: 0 };
    } catch (err: unknown) {
      return { guildId, dropped, error: toError(err) };
    }
  }
}
