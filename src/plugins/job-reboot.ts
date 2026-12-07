/**
 * The shape shared by plugins whose only job is to rebuild a feature's
 * scheduled items from storage: on startup and when a guild's database
 * recovers, and to drop pending card redraws on shutdown (see
 * `src/plugins/AGENTS.md#lifecycle`).
 */
import type { ScheduledCardDeps } from '../application/scheduled-card-deps';
import { TOKENS } from '../bot/tokens';
import { toError } from '../core/errors';
import type { Plugin, PluginRuntimeContext } from '../core/plugin';
import type { Clock } from '../core/time';
import type { Repos } from '../persistence/repositories';

/** The scheduled-item service dependencies, resolved from the plugin context. */
export const scheduledDeps = (
  ctx: PluginRuntimeContext,
): ScheduledCardDeps<keyof Repos> & { readonly clock: Clock } => ({
  client: ctx.resolve(TOKENS.DiscordClient),
  registry: ctx.resolve(TOKENS.GuildRegistry),
  jobMap: ctx.resolve(TOKENS.JobMap),
  logger: ctx.logger,
  translator: ctx.translator,
  cardRefresher: ctx.resolve(TOKENS.CardRefresher),
  clock: ctx.clock,
});

interface JobRebootPluginOptions {
  readonly id: string;
  /** Rebuilds every guild's items, or only `guildId`'s after its database recovers. */
  readonly reboot: (ctx: PluginRuntimeContext, guildId?: string) => Promise<void>;
  /** What a failed reboot leaves missing, for the error log. */
  readonly missing: string;
  /** Card-refresher key prefixes whose pending redraws are dropped on shutdown. */
  readonly cardPrefixes?: readonly string[];
}

/**
 * A plugin that reboots a feature's jobs. A failed reboot is logged rather
 * than thrown, so one feature's storage fault never disables the plugin or
 * withholds the bot's readiness. Pending redraws are in memory only; the
 * next press or closing edit redraws the card.
 */
export const createJobRebootPlugin = ({
  id,
  reboot,
  missing,
  cardPrefixes = [],
}: JobRebootPluginOptions): Plugin => {
  const rebuild = async (ctx: PluginRuntimeContext, guildId?: string): Promise<void> => {
    try {
      await reboot(ctx, guildId);
    } catch (err: unknown) {
      ctx.logger.error({ component: id, err: toError(err) }, `${id}: reboot failed; ${missing}`);
    }
  };
  return {
    id,
    onReady: (ctx) => rebuild(ctx),
    onGuildDatabaseReady: (ctx, guildId) => rebuild(ctx, guildId),
    ...(cardPrefixes.length === 0
      ? {}
      : {
          onShutdown: async (ctx: PluginRuntimeContext) => {
            const cards = ctx.resolve(TOKENS.CardRefresher);
            for (const prefix of cardPrefixes) cards.cancelAll(prefix);
          },
        }),
  };
};
