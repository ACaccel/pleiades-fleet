import type { Guild, SendableChannels } from 'discord.js';

import { logError } from '../../core/logger';
import { ancestorChannelIdsOf } from '../../infra/discord';
import { v2Edit, v2Message } from '../../infra/discord/v2';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';
import { countValidBallots, fetchCurrentMember, rawTally } from './ballots';
import { settleVoteCard } from './card-refresh';
import type { ModerationVoteDeps } from './deps';
import { isProtectedTarget, isPunishable, punishMember } from './punish';
import { settleReactionVote } from './reaction-vote';
import {
  buildTimeoutVoteCard,
  timeoutVotePasses,
  type TimeoutVoteResult,
} from './timeout-vote-view';

/** Restarted `/ban_user` votes this far past their deadline are cancelled, not enforced. */
export const TIMEOUT_VOTE_GRACE_MS = 5 * 60 * 1000;

const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

const fetchSendable = async (
  deps: Pick<ModerationVoteDeps, 'client'>,
  channelId: string,
): Promise<SendableChannels | null> => {
  const channel =
    deps.client.channels.cache.get(channelId) ??
    (await deps.client.channels.fetch(channelId).catch(() => null));
  return channel?.isSendable() ? channel : null;
};

/** Count the ballots and, on a pass, punish the target; throws on unexpected failures. */
const judgeButtonVote = async (
  deps: ModerationVoteDeps,
  guild: Guild,
  vote: ModerationVote,
  now: number,
  voteEnabled: () => boolean,
): Promise<TimeoutVoteResult> => {
  if (now - vote.endsAt > TIMEOUT_VOTE_GRACE_MS)
    return { ...rawTally(vote), status: 'cancelled', reason: 'expired' };
  if (!voteEnabled()) return { ...rawTally(vote), status: 'cancelled', reason: 'disabled' };
  const tally = await countValidBallots(guild, vote);
  if (!timeoutVotePasses(tally, vote.threshold.required)) return { ...tally, status: 'failed' };
  const target = await fetchCurrentMember(guild, vote.targetId);
  if (!target || isProtectedTarget(deps, target) || !isPunishable(target, guild))
    return { ...tally, status: 'cancelled', reason: 'target_ineligible' };
  if (!voteEnabled()) return { ...tally, status: 'cancelled', reason: 'disabled' };
  const durationMs = (vote.durationMinutes ?? 1) * 60 * 1000;
  const punishment = await punishMember(deps, guild, target, durationMs, vote.id);
  return punishment
    ? { ...tally, status: 'passed', punishment }
    : { ...tally, status: 'passed', reason: 'timeout_refused' };
};

/**
 * Show the result on the vote card, or in a new card without buttons when
 * the card is gone. Never throws: the vote is closed either way.
 */
const publishTimeoutResult = async (
  deps: ModerationVoteDeps,
  channel: SendableChannels,
  vote: ModerationVote,
  result: TimeoutVoteResult,
): Promise<void> => {
  const persona = deps.personaName();
  try {
    await settleVoteCard(deps, vote.id, async () => {
      if (!vote.messageId) throw new Error('Moderation vote message was never bound');
      const message = await channel.messages.fetch(vote.messageId);
      await message.edit(
        v2Edit([buildTimeoutVoteCard(deps.translator, vote, result, { persona })]),
      );
    });
  } catch {
    await channel
      .send(
        v2Message([
          buildTimeoutVoteCard(deps.translator, vote, result, { persona, buttons: false }),
        ]),
      )
      .catch((error: unknown) => logError(deps.logger, vote.guildId, error));
  }
};

/**
 * Judge a persisted `/ban_user` vote, or cancel it when it is too stale to
 * enforce. Button votes show the result on their card; votes started
 * before buttons existed are still counted from their 👍 reactions.
 */
export const settleTimeoutVote = async (
  deps: ModerationVoteDeps,
  vote: ModerationVote,
  now: number,
): Promise<ClosedModerationVoteStatus> => {
  const guild =
    deps.client.guilds.cache.get(vote.guildId) ??
    (await deps.client.guilds.fetch(vote.guildId).catch(() => null));
  const channel = await fetchSendable(deps, vote.channelId);
  if (!guild || !channel) return 'cancelled';
  const ancestors = ancestorChannelIdsOf(channel, guild.channels.cache);
  const voteEnabled = (): boolean => {
    const current = deps.settings?.get(vote.guildId)?.settings.moderationVote;
    return (
      current !== undefined &&
      sameIds(current.voterRoleIds, vote.voterRoleIds) &&
      deps.settings?.isEnabled(vote.guildId, 'moderation_vote', channel.id, ancestors) === true
    );
  };
  if (vote.ballotMode === 'button') {
    let result: TimeoutVoteResult;
    try {
      result = await judgeButtonVote(deps, guild, vote, now, voteEnabled);
    } catch (error: unknown) {
      // Voters still learn the vote ended; the card must not stay open.
      logError(deps.logger, guild.id, error);
      result = { ...rawTally(vote), status: 'cancelled', reason: 'judgement_failed' };
    }
    await publishTimeoutResult(deps, channel, vote, result);
    return result.status;
  }
  return settleReactionVote(
    deps,
    guild,
    channel,
    vote,
    now - vote.endsAt > TIMEOUT_VOTE_GRACE_MS,
    voteEnabled,
  );
};
