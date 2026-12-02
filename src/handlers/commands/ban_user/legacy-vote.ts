import type { ChatInputCommandInteraction, GuildMember } from 'discord.js';
import type { BaseBot } from '@bot';
import { logError } from '@core/logger';
import { judgeTimeoutVote } from '../../../application/moderation-vote/timeout-vote';
import { buildModerationVoteDepsFromBot } from '../../moderation-vote-deps';
import { msgReact, scheduleJob } from '../discord-helpers';
import { startMessageDeletionFallback } from './delete-messages-fallback';
import { buildVoteMessage } from './vote-message';

const LEGACY_THRESHOLD = 5;
const LEGACY_WINDOW_SECONDS = 60;

interface LegacyVoteInput {
  readonly member: GuildMember;
  readonly initiator: { readonly displayName: string };
  readonly duration: number;
  readonly voteEnabled: () => boolean;
}

/**
 * Without guild settings the poll and its deletion fallback stay in memory:
 * both last at most a few minutes, so a restart simply drops them.
 */
export const startLegacyVote = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
  { member, initiator, duration, voteEnabled }: LegacyVoteInput,
): Promise<void> => {
  const voterRoleId = bot.getGuildInfo(interaction.guild?.id as string)?.roles?.ban_user?.id;
  await interaction.deleteReply();
  const ch = interaction.channel;
  if (!ch?.isSendable()) return;
  const judge_msg = await ch.send(
    buildVoteMessage(bot.translator, {
      initiator: initiator.displayName,
      target: member.displayName,
      duration,
      judgeTime: LEGACY_WINDOW_SECONDS / 60,
      threshold: LEGACY_THRESHOLD,
      voterRoleId,
      flavor: bot.voteFlavor,
    }),
  );
  await msgReact(judge_msg, ['👍'], bot.logger, bot.clientId);

  const ban_judgement = () =>
    judgeTimeoutVote(buildModerationVoteDepsFromBot(bot), {
      guild: interaction.guild,
      channel: ch,
      judgeMessage: judge_msg,
      targetId: member.id,
      member,
      enforced: false,
      voterRoleIds: undefined,
      threshold: LEGACY_THRESHOLD,
      duration,
      voteEnabled,
      onTimeoutRefused: (target) =>
        startMessageDeletionFallback({
          client: bot.client,
          logger: bot.logger,
          targetMemberId: target.id,
          guildId: interaction.guild?.id,
          durationMs: duration * 60 * 1000,
        }),
    });
  // node-schedule discards the value its callback returns, so the
  // rejection has to be caught here or it escapes as a detached
  // unhandledRejection with no link back to this vote.
  scheduleJob(new Date(Date.now() + LEGACY_WINDOW_SECONDS * 1000), () => {
    void ban_judgement().catch((err: unknown) => logError(bot.logger, interaction.guild?.id, err));
  });
};
