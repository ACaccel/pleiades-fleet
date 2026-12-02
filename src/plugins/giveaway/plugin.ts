/**
 * GiveawayPlugin — rebuilds jobs on startup and guild database recovery,
 * and drops pending card redraws on shutdown.
 *
 * The plugin resolves its dependencies through `ctx` and calls
 * `rebootGiveawayJobs` from `application/giveaway`, the service the slash-command
 * handlers share, since handlers and plugins may not import each other.
 */
import { TOKENS } from '../../bot/tokens';
import type { Plugin, PluginRuntimeContext } from '../../core/plugin';
import {
  GIVEAWAY_CARD_PREFIX,
  type GiveawayDeps,
  rebootGiveawayJobs,
} from '../../application/giveaway/giveaway';
import { toError } from '../../core/errors';

const PLUGIN_ID = 'giveaway';
const PLUGIN_VERSION = '1.0.0';

const rebuildJobs = async (ctx: PluginRuntimeContext, guildId?: string): Promise<void> => {
  try {
    const client = ctx.resolve(TOKENS.DiscordClient);
    const deps: GiveawayDeps = {
      client,
      registry: ctx.resolve(TOKENS.GuildRegistry),
      jobMap: ctx.resolve(TOKENS.JobMap),
      logger: ctx.logger,
      translator: ctx.translator,
      cardRefresher: ctx.resolve(TOKENS.CardRefresher),
    };
    await rebootGiveawayJobs(deps, guildId);
  } catch (err: unknown) {
    ctx.logger.error(
      { err: toError(err) },
      'giveaway: rebootJobs failed; scheduled jobs may be missing',
    );
  }
};

export const createGiveawayPlugin = (): Plugin => ({
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  onReady: (ctx) => rebuildJobs(ctx),
  onGuildDatabaseReady: (ctx, guildId) => rebuildJobs(ctx, guildId),
  // Pending card redraws are in memory only; the next press or the draw redraws.
  onShutdown: async (ctx) => {
    ctx.resolve(TOKENS.CardRefresher).cancelAll(GIVEAWAY_CARD_PREFIX);
  },
});
