/**
 * `/thread voteban` rules shared by the command, its buttons and the
 * judgement: who may vote, who is protected, and how a vote is settled.
 */
import { PermissionFlagsBits, type Guild, type GuildMember, type ThreadChannel } from 'discord.js';

import { logError } from '../../core/logger';
import { unwrap } from '../../core/result';
import { ancestorChannelIdsOf } from '../../infra/discord';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';
import type { ThreadModerationRepo } from '../../persistence/repositories/thread-moderation.repo';
import { nowOf, type ModerationVoteDeps } from './deps';
import {
  buildThreadVoteMessage,
  rawTally,
  threadVoteBanHours,
  type ThreadVoteResult,
} from './thread-vote-view';

/** Permissions the bot needs in the thread to enforce a thread vote. */
export const THREAD_VOTE_BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ReadMessageHistory,
] as const;

const HOUR_MS = 60 * 60 * 1000;

/** A target whose vote failed cannot face another one in the thread for this long. */
export const THREAD_VOTE_FAILURE_COOLDOWN_MS = 30 * 60 * 1000;

const isUnknownMember = (error: unknown): boolean =>
  error !== null && typeof error === 'object' && 'code' in error && error.code === 10007;

/** The member, or `undefined` once they left the guild; other failures propagate. */
export const fetchCurrentMember = async (
  guild: Pick<Guild, 'members'>,
  userId: string,
): Promise<GuildMember | undefined> => {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (error: unknown) {
    if (isUnknownMember(error)) return undefined;
    throw error;
  }
};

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

/** Whether `member` may hold a ballot in this vote under its frozen voter roles. */
export const isEligibleVoter = (
  vote: Pick<ModerationVote, 'targetId' | 'voterRoleIds'>,
  userId: string,
  bot: boolean,
  roleIds: readonly string[],
  blocked: ReadonlySet<string>,
): boolean =>
  !bot &&
  userId !== vote.targetId &&
  !blocked.has(userId) &&
  (vote.voterRoleIds.length === 0 || vote.voterRoleIds.some((id) => roleIds.includes(id)));

/** Recount ballots from voters who are still members and still eligible. */
const countValidBallots = async (
  guild: Guild,
  vote: ModerationVote,
  blocked: ReadonlySet<string>,
): Promise<{ yes: number; no: number }> => {
  let yes = 0;
  let no = 0;
  for (const [userId, choice] of Object.entries(vote.ballots ?? {})) {
    const member = await fetchCurrentMember(guild, userId);
    if (
      !member ||
      !isEligibleVoter(vote, userId, member.user.bot, [...member.roles.cache.keys()], blocked)
    )
      continue;
    if (choice === 'yes') yes++;
    else no++;
  }
  return { yes, no };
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

/** Show the result on the vote card, or in a new message when the card is gone. */
const publishResult = async (
  deps: ModerationVoteDeps,
  thread: ThreadChannel,
  vote: ModerationVote,
  result: ThreadVoteResult,
): Promise<void> => {
  const view = buildThreadVoteMessage(deps.translator, vote, result);
  try {
    if (!vote.messageId) throw new Error('Thread vote message was never bound');
    const message = await thread.messages.fetch(vote.messageId);
    await message.edit(view);
  } catch {
    await thread
      .send({ ...view, components: [] })
      .catch((error: unknown) => logError(deps.logger, thread.guildId, error));
  }
};

/** Count the ballots and, on a pass, apply the ban; throws on unexpected failures. */
const judgeThreadVote = async (
  deps: ModerationVoteDeps,
  guild: Guild,
  channel: ThreadChannel,
  vote: ModerationVote,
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
    now + threadVoteBanHours(vote) * HOUR_MS,
    now,
  );
  if (banned.ok)
    return banned.value === 'permanent'
      ? { ...tally, status: 'passed' }
      : { ...tally, status: 'passed', bannedUntil: banned.value };
  logError(deps.logger, guild.id, banned.error);
  return { ...tally, status: 'cancelled', reason: 'enforcement_failed' };
};

/**
 * Judge a thread vote at its deadline. Ballots are rechecked against current
 * membership, voter roles and bans; after rechecking the feature, the target
 * and permissions, a pass bans the target for the vote's ban duration. A
 * longer ban already in force is kept, and a permanent one stays permanent.
 */
export const settleThreadVote = async (
  deps: ModerationVoteDeps,
  vote: ModerationVote,
): Promise<ClosedModerationVoteStatus> => {
  const guild =
    deps.client.guilds.cache.get(vote.guildId) ??
    (await deps.client.guilds.fetch(vote.guildId).catch(() => null));
  const channel = await guild?.channels.fetch(vote.channelId, { force: true }).catch(() => null);
  if (!guild || !channel?.isThread()) return 'cancelled';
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
