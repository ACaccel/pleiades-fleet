import type { Guild, GuildMember, Message, SendableChannels } from 'discord.js';

import type { TranslationParams } from '../../core/i18n';
import { logError } from '../../core/logger';
import { ancestorChannelIdsOf } from '../../infra/discord';
import { v2Edit, v2Message } from '../../infra/discord/v2';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';
import { countEligibleVotes } from '../guild-settings/vote';
import { countValidBallots, fetchCurrentMember, rawTally } from './ballots';
import { settleVoteCard } from './card-refresh';
import { nowOf, type ModerationVoteDeps } from './deps';
import {
  buildTimeoutVoteCard,
  timeoutVotePasses,
  type TimeoutVoteResult,
} from './timeout-vote-view';

/** Restarted `/ban_user` votes this far past their deadline are cancelled, not enforced. */
export const TIMEOUT_VOTE_GRACE_MS = 5 * 60 * 1000;

export interface TimeoutJudgementInput {
  readonly guild: Guild | null;
  /** Receives results when the vote message is gone. */
  readonly channel: SendableChannels | null;
  readonly judgeMessage: Pick<Message, 'reactions' | 'reply'> | undefined;
  readonly targetId: string;
  /** The member captured at poll start; guild-governed polls fetch a fresh one instead. */
  readonly member?: GuildMember;
  /** Guild settings govern this poll: fresh eligibility checks and no deletion fallback. */
  readonly enforced: boolean;
  /** Voter roles captured at poll start; undefined counts raw reactions. */
  readonly voterRoleIds: readonly string[] | undefined;
  readonly threshold: number;
  readonly duration: number;
  /** Re-reads the saved policy; false cancels any pending punishment. */
  readonly voteEnabled: () => boolean;
  /** Legacy fallback when Discord refuses the timeout of an ungoverned poll. */
  readonly onTimeoutRefused?: (member: GuildMember) => void;
}

const isUnknownMember = (error: unknown): boolean =>
  error !== null && typeof error === 'object' && 'code' in error && error.code === 10007;

/**
 * Count a reaction poll at its deadline and apply the timeout when it
 * passes. Used by the in-memory poll of personalities without server
 * settings and by persisted polls started before votes used buttons.
 */
export const judgeTimeoutVote = async (
  deps: Pick<ModerationVoteDeps, 'translator' | 'logger' | 'personaName'>,
  input: TimeoutJudgementInput,
): Promise<ClosedModerationVoteStatus> => {
  const { guild, judgeMessage, enforced, voterRoleIds, threshold, duration, voteEnabled } = input;
  const reply = async (key: string, params?: TranslationParams): Promise<void> => {
    const content = deps.translator?.t(key, params) ?? '';
    if (judgeMessage) await judgeMessage.reply(content);
    else await input.channel?.send({ content, allowedMentions: { parse: [] } });
  };
  if (!voteEnabled()) {
    await reply('replies:ban_user.vote_cancelled');
    return 'cancelled';
  }
  const emoji = judgeMessage?.reactions.resolve('👍');
  if (!emoji) {
    await reply('replies:ban_user.cannot_get_votes');
    return 'cancelled';
  }
  const count =
    voterRoleIds && guild
      ? await countEligibleVotes(emoji, guild, voterRoleIds, threshold)
      : emoji.count - 1;
  if (!voteEnabled()) {
    await reply('replies:ban_user.vote_cancelled');
    return 'cancelled';
  }
  if (count < threshold) {
    await reply('replies:ban_user.vote_failed', { count, threshold });
    return 'failed';
  }
  let target = input.member;
  if (enforced || !target) {
    try {
      target = await guild?.members.fetch({ user: input.targetId, force: true });
    } catch (error: unknown) {
      if (!isUnknownMember(error)) throw error;
      target = undefined;
    }
  }
  if (!target || (enforced && !target.moderatable)) {
    await reply('replies:ban_user.target_ineligible');
    return 'cancelled';
  }
  if (!voteEnabled()) {
    await reply('replies:ban_user.vote_cancelled');
    return 'cancelled';
  }
  try {
    await target.timeout(
      duration * 60 * 1000,
      deps.translator?.t('replies:ban_user.timeout_reason', { persona: deps.personaName() }) ?? '',
    );
    await reply('replies:ban_user.timed_out', {
      persona: deps.personaName(),
      user: target.user.tag,
      duration,
    });
  } catch (timeoutErr) {
    // Usually a missing ModerateMembers permission or a target above
    // the bot in the role hierarchy; the operator needs to see which.
    logError(deps.logger, guild?.id, timeoutErr);
    if (enforced || !input.onTimeoutRefused) {
      await reply('replies:ban_user.timeout_refused');
      return 'passed';
    }
    await reply('replies:ban_user.cannot_timeout', { persona: deps.personaName() });
    input.onTimeoutRefused(target);
  }
  return 'passed';
};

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

/** Count the ballots and, on a pass, apply the timeout; throws on unexpected failures. */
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
  if (!target?.moderatable) return { ...tally, status: 'cancelled', reason: 'target_ineligible' };
  if (!voteEnabled()) return { ...tally, status: 'cancelled', reason: 'disabled' };
  const durationMs = (vote.durationMinutes ?? 1) * 60 * 1000;
  try {
    await target.timeout(
      durationMs,
      deps.translator?.t('replies:ban_user.timeout_reason', { persona: deps.personaName() }) ?? '',
    );
  } catch (error: unknown) {
    // Usually a missing ModerateMembers permission or a target above the
    // bot in the role hierarchy; the operator needs to see which.
    logError(deps.logger, guild.id, error);
    return { ...tally, status: 'passed', reason: 'timeout_refused' };
  }
  return { ...tally, status: 'passed', timedOutUntil: nowOf(deps) + durationMs };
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
  return settleReactionVote(deps, guild, channel, vote, now, voteEnabled);
};

const settleReactionVote = async (
  deps: ModerationVoteDeps,
  guild: Guild,
  channel: SendableChannels,
  vote: ModerationVote,
  now: number,
  voteEnabled: () => boolean,
): Promise<ClosedModerationVoteStatus> => {
  const judgeMessage = vote.messageId
    ? await channel.messages.fetch(vote.messageId).catch(() => undefined)
    : undefined;
  if (now - vote.endsAt > TIMEOUT_VOTE_GRACE_MS) {
    const content = deps.translator?.t('replies:ban_user.vote_expired') ?? '';
    if (judgeMessage) await judgeMessage.reply(content);
    else await channel.send({ content, allowedMentions: { parse: [] } });
    return 'cancelled';
  }
  return judgeTimeoutVote(deps, {
    guild,
    channel,
    judgeMessage,
    targetId: vote.targetId,
    enforced: true,
    voterRoleIds: vote.voterRoleIds,
    threshold: vote.threshold.required,
    duration: vote.durationMinutes ?? 1,
    voteEnabled,
  });
};
