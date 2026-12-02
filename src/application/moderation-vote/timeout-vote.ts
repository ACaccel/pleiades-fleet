import type { Guild, GuildMember, Message, SendableChannels } from 'discord.js';

import type { TranslationParams } from '../../core/i18n';
import { logError } from '../../core/logger';
import { ancestorChannelIdsOf } from '../../infra/discord';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';
import { countEligibleVotes } from '../guild-settings/vote';
import type { ModerationVoteDeps } from './deps';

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

/** Count the poll at its deadline and apply the timeout when it passes. */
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

/** Judge a persisted `/ban_user` vote, or cancel it when it is too stale to enforce. */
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
  const judgeMessage = vote.messageId
    ? await channel.messages.fetch(vote.messageId).catch(() => undefined)
    : undefined;
  if (now - vote.endsAt > TIMEOUT_VOTE_GRACE_MS) {
    const content = deps.translator?.t('replies:ban_user.vote_expired') ?? '';
    if (judgeMessage) await judgeMessage.reply(content);
    else await channel.send({ content, allowedMentions: { parse: [] } });
    return 'cancelled';
  }
  const ancestors = ancestorChannelIdsOf(channel, guild.channels.cache);
  const voteEnabled = (): boolean => {
    const current = deps.settings?.get(vote.guildId)?.settings.moderationVote;
    return (
      current !== undefined &&
      sameIds(current.voterRoleIds, vote.voterRoleIds) &&
      deps.settings?.isEnabled(vote.guildId, 'moderation_vote', channel.id, ancestors) === true
    );
  };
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
