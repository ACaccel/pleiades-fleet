/**
 * `/thread voteban` rules shared by the command, its buttons and the
 * judgement: who may vote, who is protected, and how a vote is settled.
 */
import { PermissionFlagsBits, type Guild, type ThreadChannel } from 'discord.js';

import { logError } from '../../core/logger';
import { unwrap } from '../../core/result';
import { ancestorChannelIdsOf } from '../../infra/discord';
import { v2Edit, v2Message } from '../../infra/discord/v2';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
  ThreadBanVote,
} from '../../persistence/repositories/moderation-vote.repo';
import type { ThreadModerationRepo } from '../../persistence/repositories/thread-moderation.repo';
import { countValidBallots, fetchCurrentMember, rawTally } from './ballots';
import { settleVoteCard } from './card-refresh';
import { nowOf, type ModerationVoteDeps } from './deps';
import { buildThreadVoteCard, type ThreadVoteResult } from './thread-vote-view';
import {
  channelLookupFailure,
  resolveVoteGuild,
  VENUE_GONE,
  venueFound,
  type VenueLookup,
} from './venue';

/** Permissions the bot needs in the thread to enforce a thread vote. */
export const THREAD_VOTE_BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ReadMessageHistory,
] as const;

/** A target whose vote failed cannot face another one in the thread for this long. */
export const THREAD_VOTE_FAILURE_COOLDOWN_MS = 30 * 60 * 1000;

/** Why `targetId` cannot be banned by vote in this thread now, or `undefined` when they can. */
export const threadVoteTargetRefusal = async (
  deps: Pick<ModerationVoteDeps, 'isAdmin' | 'botId'>,
  repo: ThreadModerationRepo,
  thread: Pick<ThreadChannel, 'id' | 'ownerId' | 'guild'>,
  targetId: string,
  now: number,
): Promise<'voteban_target_left' | 'protected_user' | 'voteban_target_blocked' | undefined> => {
  if (targetId === thread.ownerId || deps.isAdmin(targetId) || targetId === deps.botId)
    return 'protected_user';
  if (unwrap(await repo.isManager(deps.botId, thread.id, targetId))) return 'protected_user';
  const member = await fetchCurrentMember(thread.guild, targetId);
  if (!member) return 'voteban_target_left';
  if (member.user.bot) return 'protected_user';
  if (unwrap(await repo.isBlocked(deps.botId, thread.id, targetId, now)))
    return 'voteban_target_blocked';
  return undefined;
};

/** Why a passing vote cannot be enforced now, or `undefined` when it can. */
const enforcementRefusal = async (
  deps: ModerationVoteDeps,
  repo: ThreadModerationRepo,
  guild: Guild,
  thread: ThreadChannel,
  vote: ModerationVote,
  now: number,
): Promise<string | undefined> => {
  const ancestors = thread.parentId
    ? [
        thread.parentId,
        ...ancestorChannelIdsOf(guild.channels.cache.get(thread.parentId), guild.channels.cache),
      ]
    : [];
  if (
    !deps.threadModerationEnabled ||
    (deps.settings && !deps.settings.isEnabled(guild.id, 'thread_vote', thread.id, ancestors))
  )
    return 'disabled';
  const target = await threadVoteTargetRefusal(deps, repo, thread, vote.targetId, now);
  if (target === 'voteban_target_blocked') return undefined;
  if (target) return target === 'voteban_target_left' ? 'target_left' : 'protected';
  const me = guild.members.me ?? (await guild.members.fetchMe());
  if (!thread.permissionsFor(me)?.has([...THREAD_VOTE_BOT_PERMISSIONS])) return 'permissions';
  return undefined;
};

/**
 * Show the result on the vote card, converting a legacy embed card in place,
 * or in a new card without buttons when the card is gone.
 */
const publishResult = async (
  deps: ModerationVoteDeps,
  thread: ThreadChannel,
  vote: ThreadBanVote,
  result: ThreadVoteResult,
): Promise<void> => {
  try {
    await settleVoteCard(deps, vote.id, async () => {
      if (!vote.messageId) throw new Error('Thread vote message was never bound');
      const message = await thread.messages.fetch(vote.messageId);
      await message.edit(v2Edit([buildThreadVoteCard(deps.translator, vote, result)]));
    });
  } catch {
    await thread
      .send(v2Message([buildThreadVoteCard(deps.translator, vote, result, { buttons: false })]))
      .catch((error: unknown) => logError(deps.logger, thread.guildId, error));
  }
};

/** Count the ballots and, on a pass, apply the ban; throws on unexpected failures. */
const judgeThreadVote = async (
  deps: ModerationVoteDeps,
  guild: Guild,
  channel: ThreadChannel,
  vote: ThreadBanVote,
): Promise<ThreadVoteResult> => {
  const repo = deps.registry.getRepos(guild.id)?.threadModeration;
  if (!repo) throw new Error('Thread moderation repository unavailable');
  const now = nowOf(deps);
  const blocked = new Set(
    unwrap(await repo.listBlocked(deps.botId, channel.id, now)).map((entry) => entry.userId),
  );
  const tally = await countValidBallots(guild, vote, blocked);
  if (tally.yes + tally.no < vote.threshold.required || tally.yes <= tally.no) {
    return { ...tally, status: 'failed' };
  }
  const reason = await enforcementRefusal(deps, repo, guild, channel, vote, now);
  if (reason) return { ...tally, status: 'cancelled', reason };
  const banned = await repo.blockUntil(
    deps.botId,
    channel.id,
    vote.targetId,
    now + vote.banDurationSeconds * 1000,
    now,
  );
  if (banned.ok)
    return banned.value === 'permanent'
      ? { ...tally, status: 'passed' }
      : { ...tally, status: 'passed', bannedUntil: banned.value };
  logError(deps.logger, guild.id, banned.error);
  return { ...tally, status: 'cancelled', reason: 'enforcement_failed' };
};

/** Where a thread vote is judged. */
export interface ThreadVoteVenue {
  readonly kind: 'thread_ban';
  readonly guild: Guild;
  readonly channel: ThreadChannel;
}

/**
 * The thread a vote was started in, fetched fresh so its parent and
 * permissions are current. A thread that is no longer a thread is gone.
 */
export const resolveThreadVoteVenue = async (
  deps: Pick<ModerationVoteDeps, 'client'>,
  vote: Pick<ModerationVote, 'guildId' | 'channelId'>,
): Promise<VenueLookup<ThreadVoteVenue>> => {
  const guild = await resolveVoteGuild(deps, vote.guildId);
  if (guild.status !== 'found') return guild;
  try {
    const channel = await guild.value.channels.fetch(vote.channelId, { force: true });
    return channel?.isThread()
      ? venueFound({ kind: 'thread_ban', guild: guild.value, channel })
      : VENUE_GONE;
  } catch (error) {
    return channelLookupFailure(error);
  }
};

/**
 * Judge a thread vote at its deadline. Ballots are rechecked against current
 * membership, voter roles and bans; after rechecking the feature, the target
 * and permissions, a pass bans the target for the vote's ban duration. A
 * longer ban already in force is kept, and a permanent one stays permanent.
 */
export const settleThreadVote = async (
  deps: ModerationVoteDeps,
  vote: ThreadBanVote,
  { guild, channel }: ThreadVoteVenue,
): Promise<ClosedModerationVoteStatus> => {
  let result: ThreadVoteResult;
  try {
    result = await judgeThreadVote(deps, guild, channel, vote);
  } catch (error: unknown) {
    // Participants still learn the vote ended; the card must not stay open.
    logError(deps.logger, guild.id, error);
    result = { ...rawTally(vote), status: 'cancelled', reason: 'judgement_failed' };
  }
  await publishResult(deps, channel, vote, result);
  return result.status;
};
