/**
 * ActivityPlugin — rebuilds activity and roll-call jobs on startup and
 * guild database recovery, and drops their pending card redraws on shutdown.
 *
 * The plugin resolves its dependencies through `ctx` and calls the
 * application services the command and button handlers share, since
 * handlers and plugins may not import each other. Roll calls are rebuilt
 * here too because closing one records attendance on its activity.
 */
import { TOKENS } from '../../bot/tokens';
import type { Plugin, PluginRuntimeContext } from '../../core/plugin';
import { ACTIVITY_CARD_PREFIX, rebootActivityJobs } from '../../application/activity/activity';
import {
  ROLL_CALL_CARD_PREFIX,
  rebootRollCalls,
  type RollCallDeps,
} from '../../application/roll-call/roll-call';
import { toError } from '../../core/errors';

const PLUGIN_ID = 'activity';
const PLUGIN_VERSION = '1.0.0';

const rebuildJobs = async (ctx: PluginRuntimeContext, guildId?: string): Promise<void> => {
  try {
    const client = ctx.resolve(TOKENS.DiscordClient);
    const deps: RollCallDeps = {
      client,
      registry: ctx.resolve(TOKENS.GuildRegistry),
      jobMap: ctx.resolve(TOKENS.JobMap),
      logger: ctx.logger,
      translator: ctx.translator,
      cardRefresher: ctx.resolve(TOKENS.CardRefresher),
    };
    await rebootActivityJobs(deps, guildId);
    await rebootRollCalls(deps, guildId);
  } catch (err: unknown) {
    ctx.logger.error(
      { err: toError(err) },
      'activity: rebootJobs failed; scheduled jobs may be missing',
    );
  }
};

export const createActivityPlugin = (): Plugin => ({
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  onReady: (ctx) => rebuildJobs(ctx),
  onGuildDatabaseReady: (ctx, guildId) => rebuildJobs(ctx, guildId),
  // Pending card redraws are in memory only; the next press or close redraws.
  onShutdown: async (ctx) => {
    const cards = ctx.resolve(TOKENS.CardRefresher);
    cards.cancelAll(ACTIVITY_CARD_PREFIX);
    cards.cancelAll(ROLL_CALL_CARD_PREFIX);
  },
});
