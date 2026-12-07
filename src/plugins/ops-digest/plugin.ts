/**
 * OpsDigestPlugin — konata's daily operator digest.
 *
 * At `ops_digest.time` in its time zone it posts one card for the previous
 * day to the operator channel, and on `weeklyOn` a weekly card for the
 * previous seven days. Data comes from the bot presence registry and each
 * listed guild's usage collections (read through the shared client without
 * creating anything) and from each bot's file logs under `LOG_DIR`.
 *
 * - Idempotent: each digest claims its period in `ops_digest_runs` in the
 *   usage hub's database before posting and is marked posted after, so a
 *   restart near the posting time never posts twice.
 * - Catch-up: on ready, and when the hub database recovers, a digest due
 *   earlier the same day that was not posted is posted once.
 * - Failure: a digest that cannot be built or sent logs one error, posts
 *   nothing, releases its claim and is retried up to twice, 15 minutes apart.
 */
import { MessageFlags, type Client } from 'discord.js';

import { TOKENS } from '../../bot/tokens';
import { ConfigurationError, toError } from '../../core/errors';
import { asGuildId } from '../../core/ids';
import type { Plugin, PluginRuntimeContext } from '../../core/plugin';
import { logError } from '../../core/logger';
import { JobManager } from '@core/scheduling';
import { usageDayOf } from '../../application/usage';
import {
  buildOpsDigest,
  minutesOfDay,
  parseOpsDigestConfig,
  shiftDay,
  weekdayOf,
  WEEKDAYS,
  type DigestSources,
  type OpsDigestMessage,
} from '../../application/ops-digest';
import type { ConnectionManager } from '../../infra/mongo/connection-manager';
import {
  MongoOpsDigestRunRepo,
  MongoUsageReportRepo,
  type OpsDigestRunKey,
  type OpsDigestRunRepo,
} from '../../persistence/repositories';
import type { OpsDigestKind } from '../../persistence/schemas';

const PLUGIN_ID = 'ops-digest';
const COMPONENT = 'ops-digest';
const DAILY_JOB = 'ops-digest:daily';
const RETRY_JOB = 'ops-digest:retry';
/** A claim older than this belongs to a run that died before posting. */
const STALE_CLAIM_MS = 10 * 60 * 1000;
const RETRY_DELAY_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 3;

interface OpsDigestPluginOptions {
  /** The raw `ops_digest` block. */
  readonly config: unknown;
  /** Konata's client id, recorded on each run. */
  readonly botId: string;
  /** `usage.hubGuildId`: the presence registry and the run records. */
  readonly hubGuildId: string | undefined;
  /** `usage.timeZone`, the default digest time zone. */
  readonly usageTimeZone: string;
  /** `LOG_DIR` when this host writes file logs. */
  readonly logRoot: string | undefined;
}

/** What the digest did for one period. */
type DigestOutcome = 'posted' | 'skipped' | 'failed';

/**
 * @throws {z.ZodError} on an invalid block.
 * @throws {ConfigurationError} when the digest is enabled without a hub guild.
 */
export const createOpsDigestPlugin = (options: OpsDigestPluginOptions): Plugin => {
  const config = parseOpsDigestConfig(options.config);
  if (config?.enabled === true && options.hubGuildId === undefined) {
    throw new ConfigurationError({
      code: 'INVALID_CONFIG_JSON',
      messageKey: 'errors:bot.ops_digest_hub_missing',
      context: { operation: 'createOpsDigestPlugin', input: { botId: options.botId } },
    });
  }
  const hubGuildId = options.hubGuildId ?? '';
  const timeZone = config?.timeZone ?? options.usageTimeZone;
  const [hour = 9, minute = 0] = (config?.time ?? '09:00').split(':').map(Number);
  const postAt = hour * 60 + minute;
  const weeklyOn = WEEKDAYS.indexOf(config?.weeklyOn ?? 'monday');

  let jobs: JobManager | undefined;
  let connections: ConnectionManager | undefined;
  let client: Client | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const attempts = new Map<string, number>();

  const sources = (manager: ConnectionManager): DigestSources => ({
    presence: async () =>
      new MongoUsageReportRepo(await manager.readDatabase(asGuildId(hubGuildId))).presence(),
    usage: async (guildId) =>
      new MongoUsageReportRepo(await manager.readDatabase(asGuildId(guildId))),
    logRoot: options.logRoot,
  });

  const send = async (message: OpsDigestMessage): Promise<string> => {
    if (client === undefined || config === undefined)
      throw new Error('digest plugin not initialised');
    const channel = await client.channels.fetch(config.channelId);
    if (channel === null || !channel.isSendable() || !('guildId' in channel)) {
      throw new Error(`operator channel ${config.channelId} is not a sendable guild channel`);
    }
    if (channel.guildId !== config.guildId) {
      throw new Error(`operator channel ${config.channelId} is not in guild ${config.guildId}`);
    }
    const sent = await channel.send({
      components: [...message.components],
      files: message.files.map((file) => ({ attachment: file.data, name: file.name })),
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    return sent.id;
  };

  const runOne = async (
    ctx: PluginRuntimeContext,
    kind: OpsDigestKind,
    today: string,
    nowMs: number,
  ): Promise<DigestOutcome> => {
    if (connections === undefined) return 'skipped';
    const period = shiftDay(today, -1);
    const key: OpsDigestRunKey = { bot: options.botId, kind, period };
    const label = `${kind} digest ending ${period}`;
    let runs: OpsDigestRunRepo;
    try {
      runs = new MongoOpsDigestRunRepo(await connections.getConnection(asGuildId(hubGuildId)));
    } catch (err: unknown) {
      logError(ctx.logger, null, err, { component: COMPONENT, message: `${label} not posted` });
      return 'failed';
    }
    const claimed = await runs.claim(key, new Date(nowMs), new Date(nowMs - STALE_CLAIM_MS));
    if (!claimed.ok) {
      logError(ctx.logger, null, claimed.error, {
        component: COMPONENT,
        message: `${label} not posted`,
      });
      return 'failed';
    }
    if (!claimed.value) return 'skipped';
    let messageId: string;
    try {
      const message = await buildOpsDigest(sources(connections), {
        kind,
        today,
        timeZone,
        nowMs,
        translator: ctx.translator,
        logger: ctx.logger,
      });
      messageId = await send(message);
    } catch (err: unknown) {
      logError(ctx.logger, null, toError(err), {
        component: COMPONENT,
        message: `${label} not posted`,
        fields: { kind, period },
      });
      await runs.release(key);
      return 'failed';
    }
    const marked = await runs.markPosted(key, messageId, new Date(ctx.clock.now()));
    if (!marked.ok) {
      ctx.logger.warn(
        { component: COMPONENT, err: marked.error, kind },
        'ops-digest: posted but not recorded',
      );
    }
    ctx.logger.info({ component: COMPONENT, kind, period, messageId }, 'ops-digest: posted');
    return 'posted';
  };

  /** Post every digest due today that is not posted yet; runs one at a time. */
  const runDue = (ctx: PluginRuntimeContext): Promise<readonly DigestOutcome[]> => {
    const run = queue.then(async (): Promise<readonly DigestOutcome[]> => {
      if (stopped) return [];
      const nowMs = ctx.clock.now();
      if (minutesOfDay(nowMs, timeZone) < postAt) return [];
      const today = usageDayOf(nowMs, timeZone);
      const kinds: OpsDigestKind[] =
        weekdayOf(today) === weeklyOn ? ['daily', 'weekly'] : ['daily'];
      const outcomes: DigestOutcome[] = [];
      for (const kind of kinds) outcomes.push(await runOne(ctx, kind, today, nowMs));
      if (outcomes.includes('failed')) {
        if (!attempts.has(today)) attempts.clear();
        const tries = (attempts.get(today) ?? 0) + 1;
        attempts.set(today, tries);
        if (tries < MAX_ATTEMPTS && jobs !== undefined) {
          jobs.schedule(RETRY_JOB, new Date(nowMs + RETRY_DELAY_MS), () => runDue(ctx));
        }
      }
      return outcomes;
    });
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    id: PLUGIN_ID,

    async init(ctx): Promise<void> {
      if (config?.enabled !== true) return;
      connections = ctx.resolve(TOKENS.ConnectionManager);
      client = ctx.resolve(TOKENS.DiscordClient);
      jobs = new JobManager(ctx.resolve(TOKENS.JobMap), ctx.logger);
    },

    async onReady(ctx): Promise<void> {
      if (jobs === undefined) return;
      jobs.scheduleRecurring(DAILY_JOB, `${minute} ${hour} * * *`, () => runDue(ctx), timeZone);
      // Not awaited: building the digest reads every guild and must not hold readiness.
      void runDue(ctx);
    },

    async onGuildDatabaseReady(ctx, guildId): Promise<void> {
      if (jobs === undefined || guildId !== hubGuildId) return;
      void runDue(ctx);
    },

    async onShutdown(): Promise<void> {
      stopped = true;
      jobs?.cancel(DAILY_JOB);
      jobs?.cancel(RETRY_JOB);
    },
  };
};
