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
import {
  buildTimeoutVoteCard,
  timeoutVotePasses,
  type TimeoutVoteResult,
} from './timeout-vote-view';
import {
  channelLookupFailure,
  resolveVoteGuild,
  VENUE_GONE,
  venueFound,
  type VenueLookup,
} from './venue';

/** Restarted `/vote timeout` votes this far past their deadline are cancelled, not enforced. */
export const TIMEOUT_VOTE_GRACE_MS = 5 * 60 * 1000;

const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

/** Where a `/vote timeout` vote is judged. */
export interface TimeoutVoteVenue {
  readonly kind: 'timeout';
  readonly guild: Guild;
  readonly channel: SendableChannels;
}

/** The vote's guild and its channel; a channel that cannot hold messages is gone. */
export const resolveTimeoutVoteVenue = async (
  deps: Pick<ModerationVoteDeps, 'client'>,
  vote: Pick<ModerationVote, 'guildId' | 'channelId'>,
): Promise<VenueLookup<TimeoutVoteVenue>> => {
  const guild = await resolveVoteGuild(deps, vote.guildId);
  if (guild.status !== 'found') return guild;
  try {
    const channel =
      deps.client.channels.cache.get(vote.channelId) ??
      (await deps.client.channels.fetch(vote.channelId));
    return channel?.isSendable()
      ? venueFound({ kind: 'timeout', guild: guild.value, channel })
      : VENUE_GONE;
  } catch (error) {
    return channelLookupFailure(error);
  }
};

/**
 * Count the ballots and, on a pass, punish the target; throws on unexpected failures.
 * Nothing is trusted from vote time: ballots are recounted against current membership
 * and voter roles, and the target's membership, protection and the bot's authority to
 * time them out (or delete their messages) are read again before punishing.
 */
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
 * Judge a persisted `/vote timeout` vote, or cancel it when it is too stale to
 * enforce, and show the result on its card.
 */
export const settleTimeoutVote = async (
  deps: ModerationVoteDeps,
  vote: ModerationVote,
  now: number,
  { guild, channel }: TimeoutVoteVenue,
): Promise<ClosedModerationVoteStatus> => {
  const ancestors = ancestorChannelIdsOf(channel, guild.channels.cache);
  const voteEnabled = (): boolean => {
    const current = deps.settings?.get(vote.guildId)?.settings.moderationVote;
    return (
      current !== undefined &&
      sameIds(current.voterRoleIds, vote.voterRoleIds) &&
      deps.settings?.isEnabled(vote.guildId, 'moderation_vote', channel.id, ancestors) === true
    );
  };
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
};
