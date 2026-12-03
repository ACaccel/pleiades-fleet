/**
 * ModerationVotePlugin — reschedules persisted moderation votes and
 * restores the `/vote timeout` punishments still in force on startup and
 * guild database recovery, through the service the `/vote timeout` and
 * `/thread voteban` handlers share in `application/moderation-vote`, and
 * drops pending vote-card redraws on shutdown.
 */
import { TOKENS } from '../../bot/tokens';
import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Plugin } from '../../core/plugin';
import { VOTE_CARD_PREFIX } from '../../application/moderation-vote/card-refresh';
import { rebootModerationVotes } from '../../application/moderation-vote/service';
import { createJobRebootPlugin, scheduledDeps } from '../job-reboot';

interface ModerationVotePluginOptions {
  readonly botId: string;
  readonly settings: GuildSettingsRuntime | undefined;
  /** How results name this bot; read lazily, inside the guild's locale. */
  readonly personaName: () => string;
  readonly isAdmin: (userId: string) => boolean;
  readonly threadModerationEnabled: boolean;
}

export const createModerationVotePlugin = (options: ModerationVotePluginOptions): Plugin =>
  createJobRebootPlugin({
    id: 'moderation-vote',
    reboot: (ctx, guildId) =>
      rebootModerationVotes(
        { ...scheduledDeps(ctx), punishments: ctx.resolve(TOKENS.MemberPunishments), ...options },
        guildId,
      ),
    missing: 'open votes may be missing',
    cardPrefixes: [VOTE_CARD_PREFIX],
  });
