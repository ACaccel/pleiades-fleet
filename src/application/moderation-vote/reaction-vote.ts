/**
 * `/ban_user` polls counted from 👍 reactions: the in-memory poll of
 * personalities without server settings, and persisted polls started
 * before votes used buttons. Results are posted as plain replies.
 */
import type { Guild, GuildMember, Message, SendableChannels } from 'discord.js';

import type { TranslationParams } from '../../core/i18n';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';
import { countEligibleVotes } from '../guild-settings/vote';
import { fetchCurrentMember } from './ballots';
import type { ModerationVoteDeps } from './deps';
import { isProtectedTarget, isPunishable, punishMember } from './punish';

export interface TimeoutJudgementInput {
  readonly guild: Guild | null;
  /** Receives results when the vote message is gone. */
  readonly channel: SendableChannels | null;
  readonly judgeMessage: Pick<Message, 'reactions' | 'reply'> | undefined;
  readonly targetId: string;
  /** The member captured at poll start; guild-governed polls fetch a fresh one instead. */
  readonly member?: GuildMember;
  /** Guild settings govern this poll: the target is fetched fresh at judgement. */
  readonly enforced: boolean;
  /** Persisted polls: the vote the applied punishment is stored on. */
  readonly voteId?: string;
  /** Voter roles captured at poll start; undefined counts raw reactions. */
  readonly voterRoleIds: readonly string[] | undefined;
  readonly threshold: number;
  readonly duration: number;
  /** Re-reads the saved policy; false cancels any pending punishment. */
  readonly voteEnabled: () => boolean;
}

/** Count a reaction poll at its deadline and punish the target when it passes. */
export const judgeTimeoutVote = async (
  deps: ModerationVoteDeps,
  input: TimeoutJudgementInput,
): Promise<ClosedModerationVoteStatus> => {
  const { guild, judgeMessage, voterRoleIds, threshold, duration, voteEnabled } = input;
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
  const target =
    input.enforced || !input.member
      ? guild && (await fetchCurrentMember(guild, input.targetId))
      : input.member;
  if (!guild || !target || isProtectedTarget(deps, target) || !isPunishable(target, guild)) {
    await reply('replies:ban_user.target_ineligible');
    return 'cancelled';
  }
  if (!voteEnabled()) {
    await reply('replies:ban_user.vote_cancelled');
    return 'cancelled';
  }
  const persona = deps.personaName();
  const punishment = await punishMember(deps, guild, target, duration * 60_000, input.voteId);
  if (!punishment) await reply('replies:ban_user.timeout_refused');
  else if (punishment.mode === 'timeout')
    await reply('replies:ban_user.timed_out', { persona, user: target.user.tag, duration });
  else await reply('replies:ban_user.cannot_timeout', { persona, user: target.user.tag, duration });
  return 'passed';
};

/** Judge a persisted reaction poll, or cancel it when it ended too long ago. */
export const settleReactionVote = async (
  deps: ModerationVoteDeps,
  guild: Guild,
  channel: SendableChannels,
  vote: ModerationVote,
  expired: boolean,
  voteEnabled: () => boolean,
): Promise<ClosedModerationVoteStatus> => {
  const judgeMessage = vote.messageId
    ? await channel.messages.fetch(vote.messageId).catch(() => undefined)
    : undefined;
  if (expired) {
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
    voteId: vote.id,
    voterRoleIds: vote.voterRoleIds,
    threshold: vote.threshold.required,
    duration: vote.durationMinutes ?? 1,
    voteEnabled,
  });
};
