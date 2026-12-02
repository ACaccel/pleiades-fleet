/**
 * Ballot rules shared by every button vote (`/thread voteban` and
 * `/ban_user`): who may hold a ballot, and how ballots are recounted at
 * judgement against current membership.
 */
import type { Guild, GuildMember } from 'discord.js';

import type { ModerationVote } from '../../persistence/repositories/moderation-vote.repo';

export interface VoteTally {
  readonly yes: number;
  readonly no: number;
}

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

/** Whether `userId` may hold a ballot in this vote under its frozen voter roles. */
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

/** Every stored ballot, without rechecking who cast it; for open cards and failed judgements. */
export const rawTally = (vote: Pick<ModerationVote, 'ballots'>): VoteTally => {
  const choices = Object.values(vote.ballots ?? {});
  return {
    yes: choices.filter((choice) => choice === 'yes').length,
    no: choices.filter((choice) => choice === 'no').length,
  };
};

/**
 * Recount ballots from voters who are still members and still eligible
 * under the vote's frozen voter roles; `blocked` voters do not count.
 */
export const countValidBallots = async (
  guild: Pick<Guild, 'members'>,
  vote: Pick<ModerationVote, 'targetId' | 'voterRoleIds' | 'ballots'>,
  blocked: ReadonlySet<string> = new Set(),
): Promise<VoteTally> => {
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
