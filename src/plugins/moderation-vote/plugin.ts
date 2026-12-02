/**
 * ModerationVotePlugin — reschedules persisted moderation votes and
 * restores the `/ban_user` punishments still in force on startup and guild
 * database recovery, through the service the `/ban_user` and
 * `/thread voteban` handlers share in `application/moderation-vote`, and
 * drops pending vote-card redraws on shutdown.
 */
import { TOKENS } from '../../bot/tokens';
import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Plugin, PluginRuntimeContext } from '../../core/plugin';
import type { ModerationVoteDeps } from '../../application/moderation-vote/deps';
import { VOTE_CARD_PREFIX } from '../../application/moderation-vote/card-refresh';
import { rebootModerationVotes } from '../../application/moderation-vote/service';
import { toError } from '../../core/errors';

const PLUGIN_ID = 'moderation-vote';
const PLUGIN_VERSION = '1.0.0';

interface ModerationVotePluginOptions {
  readonly botId: string;
  readonly settings: GuildSettingsRuntime | undefined;
  /** How results name this bot; read lazily, inside the guild's locale. */
  readonly personaName: () => string;
  readonly isAdmin: (userId: string) => boolean;
  readonly threadModerationEnabled: boolean;
}

export const createModerationVotePlugin = (options: ModerationVotePluginOptions): Plugin => {
  const rebuild = async (ctx: PluginRuntimeContext, guildId?: string): Promise<void> => {
    try {
      const deps: ModerationVoteDeps = {
        client: ctx.resolve(TOKENS.DiscordClient),
        botId: options.botId,
        registry: ctx.resolve(TOKENS.GuildRegistry),
        jobMap: ctx.resolve(TOKENS.JobMap),
        cardRefresher: ctx.resolve(TOKENS.CardRefresher),
        punishments: ctx.resolve(TOKENS.MemberPunishments),
        logger: ctx.logger,
        translator: ctx.translator,
        settings: options.settings,
        personaName: options.personaName,
        isAdmin: options.isAdmin,
        threadModerationEnabled: options.threadModerationEnabled,
      };
      await rebootModerationVotes(deps, guildId);
    } catch (err: unknown) {
      ctx.logger.error(
        { err: toError(err) },
        'moderation-vote: reboot failed; open votes may be missing',
      );
    }
  };
  return {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    onReady: (ctx) => rebuild(ctx),
    onGuildDatabaseReady: (ctx, guildId) => rebuild(ctx, guildId),
    // Pending card redraws are in memory only; the next ballot or the judgement redraws.
    onShutdown: async (ctx) => {
      ctx.resolve(TOKENS.CardRefresher).cancelAll(VOTE_CARD_PREFIX);
    },
  };
};
