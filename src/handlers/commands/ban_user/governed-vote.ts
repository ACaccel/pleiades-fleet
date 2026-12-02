import { randomBytes } from 'node:crypto';
import {
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Message,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { logError } from '@core/logger';
import { unwrap } from '@core/result';
import type { GuildSettings } from '@core/guild-settings';
import { scheduleModerationVote } from '../../../application/moderation-vote/service';
import { countActiveAuthors, requiredVotes } from '../../../application/moderation-vote/threshold';
import {
  buildTimeoutVoteCard,
  buildTimeoutVoteLine,
} from '../../../application/moderation-vote/timeout-vote-view';
import { v2Message } from '../../../infra/discord/v2';
import type {
  ModerationVote,
  ModerationVoteThreshold,
} from '../../../persistence/repositories/moderation-vote.repo';
import { buildModerationVoteDepsFromBot } from '../../moderation-vote-deps';

/** `/ban_user` counts authors active in the channel over this window. */
const ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000;

interface GovernedVoteInput {
  readonly preferences: GuildSettings['moderationVote'];
  readonly member: GuildMember;
  readonly initiator: { readonly id: string };
  readonly duration: number;
}

const reply = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
  key: string,
): Promise<void> => {
  await interaction.editReply({ content: bot.translator?.t(key) ?? '' });
};

/**
 * Start a guild-governed poll. It is persisted before the call is posted,
 * so a restart reschedules its judgement instead of dropping it. Members
 * vote with the card's buttons; with voter roles, a ping line precedes
 * the card and is taken back if the card cannot be sent.
 */
export const startGovernedVote = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
  { preferences, member, initiator, duration }: GovernedVoteInput,
): Promise<void> => {
  const guildId = interaction.guildId;
  const channel = interaction.channel;
  const repo = guildId ? bot.getRepos(guildId)?.moderationVote : undefined;
  if (!guildId || !channel?.isSendable() || !repo) {
    await reply(interaction, bot, 'replies:ban_user.unavailable');
    return;
  }
  let threshold: ModerationVoteThreshold = { mode: 'fixed', required: preferences.threshold };
  if (preferences.thresholdMode === 'dynamic') {
    // Without Read Message History Discord returns an empty page instead of an
    // error, which would silently drop the threshold to its floor.
    if (
      !interaction.appPermissions.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
      ])
    ) {
      await reply(interaction, bot, 'replies:ban_user.activity_unavailable');
      return;
    }
    let active;
    try {
      active = await countActiveAuthors(
        channel,
        Date.now() - ACTIVITY_WINDOW_MS,
        new Set([member.id]),
      );
    } catch (error: unknown) {
      // The threshold is never guessed: without the activity count, no poll starts.
      logError(bot.logger, guildId, error);
      await reply(interaction, bot, 'replies:ban_user.activity_unavailable');
      return;
    }
    const ratioPercent = preferences.activeRatioPercent;
    threshold = {
      mode: 'dynamic',
      required: requiredVotes('dynamic', preferences.threshold, ratioPercent, active.count),
      active: active.count,
      activeCapped: active.capped,
      ratioPercent,
    };
  }
  // Taken after the activity scan so its latency does not shorten the poll.
  const now = Date.now();
  const vote = {
    id: randomBytes(12).toString('hex'),
    botId: bot.clientId,
    guildId,
    channelId: channel.id,
    kind: 'timeout' as const,
    ballotMode: 'button' as const,
    targetId: member.id,
    initiatorId: initiator.id,
    threshold,
    voterRoleIds: [...preferences.voterRoleIds],
    durationMinutes: duration,
    endsAt: now + preferences.voteWindowSeconds * 1000,
    createdAt: now,
  };
  // Only thread votes take the one-open-vote locks, so a timeout vote is always created.
  unwrap(await repo.create(vote));
  await interaction.deleteReply();
  const open: ModerationVote = { ...vote, messageId: null, status: 'open', ballots: {} };
  const line = buildTimeoutVoteLine(bot.translator, open);
  let message: Message;
  try {
    const sentLine = line ? await channel.send(line) : undefined;
    try {
      message = await channel.send(
        v2Message([
          buildTimeoutVoteCard(bot.translator, open, undefined, { flavor: bot.voteFlavor }),
        ]),
      );
    } catch (error: unknown) {
      if (sentLine)
        await sentLine.delete().catch((cleanup: unknown) => logError(bot.logger, guildId, cleanup));
      throw error;
    }
  } catch (error: unknown) {
    const closed = await repo.close(bot.clientId, vote.id, 'open', 'cancelled', Date.now());
    if (!closed.ok) logError(bot.logger, guildId, closed.error);
    throw error;
  }
  const bound = await repo.bindMessage(bot.clientId, vote.id, message.id);
  if (!bound.ok) logError(bot.logger, guildId, bound.error);
  scheduleModerationVote(buildModerationVoteDepsFromBot(bot), vote);
};
