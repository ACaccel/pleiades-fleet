/**
 * Who reviews `/thread claim` requests.
 *
 * A server's reviewers are the users and roles it lists in `/settings`, or
 * by default its managers (the owner and members with Manage Server). Bot
 * admins only decide claims created before server reviewers existed, which
 * were delivered to them.
 */
import type { Guild, GuildMember } from 'discord.js';
import type { BaseBot } from '@bot';
import { isGuildManager } from '../application/guild-settings/authority';
import { isUnknownMemberError } from '../infra/discord/unknown-member';
import type { ThreadClaim } from '../persistence/repositories/thread-moderation.repo';
import { ThreadManagementError } from './thread-management-common';

/** Most review cards one claim sends. */
export const MAX_CLAIM_RECIPIENTS = 25;

export type ClaimReviewers =
  | { readonly kind: 'managers' }
  | {
      readonly kind: 'listed';
      readonly userIds: readonly string[];
      readonly roleIds: readonly string[];
    };

/** The server's listed reviewers, or its managers while nothing is listed. */
export const claimReviewers = (bot: BaseBot, guildId: string): ClaimReviewers => {
  if (!bot.guildSettings) return { kind: 'managers' };
  const snapshot = bot.guildSettings.get(guildId);
  if (!snapshot) throw new ThreadManagementError('unavailable');
  const { claimReviewerUserIds: userIds, claimReviewerRoleIds: roleIds } =
    snapshot.settings.threadManagement;
  return userIds.length || roleIds.length
    ? { kind: 'listed', userIds, roleIds }
    : { kind: 'managers' };
};

const isReviewer = (guild: Guild, member: GuildMember, reviewers: ClaimReviewers): boolean =>
  !member.user.bot &&
  (reviewers.kind === 'managers'
    ? isGuildManager(guild.ownerId, member.id, member.permissions)
    : reviewers.userIds.includes(member.id) ||
      reviewers.roleIds.some((id) => member.roles.cache.has(id)));

const currentMember = async (guild: Guild, userId: string): Promise<GuildMember | undefined> => {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (error) {
    if (isUnknownMemberError(error)) return undefined;
    throw error;
  }
};

const byId = (left: GuildMember, right: GuildMember): number =>
  BigInt(left.id) < BigInt(right.id) ? -1 : 1;

/**
 * The users who receive a claim's review card, in order: listed users who
 * are still members, then members of the listed roles by role order and ID;
 * or, by default, the owner and then other managers by ID. Bots and the
 * applicant are skipped and duplicates appear once. Throws when nobody
 * remains, or when more than {@link MAX_CLAIM_RECIPIENTS} would qualify, so
 * no claim is recorded: past the cap some reviewers would never see it, so the
 * server must name a smaller set of reviewers instead.
 */
export const resolveClaimRecipients = async (
  guild: Guild,
  reviewers: ClaimReviewers,
  applicantId: string,
): Promise<string[]> => {
  const listed =
    reviewers.kind === 'listed'
      ? await Promise.all(reviewers.userIds.map((id) => currentMember(guild, id)))
      : [];
  // Roles and permissions need the full member list; the cache may hold only part of it.
  const members =
    reviewers.kind === 'managers' || reviewers.roleIds.length > 0
      ? [...(await guild.members.fetch()).values()]
      : [];
  const candidates =
    reviewers.kind === 'managers'
      ? members
          .filter((member) => isReviewer(guild, member, reviewers))
          .sort((left, right) =>
            left.id === guild.ownerId ? -1 : right.id === guild.ownerId ? 1 : byId(left, right),
          )
      : [
          ...listed,
          ...reviewers.roleIds.flatMap((roleId) =>
            members.filter((member) => member.roles.cache.has(roleId)).sort(byId),
          ),
        ];
  const recipients = new Set<string>();
  for (const member of candidates) {
    if (!member || member.user.bot || member.id === applicantId) continue;
    recipients.add(member.id);
  }
  if (!recipients.size) throw new ThreadManagementError('claim_no_reviewers');
  if (recipients.size > MAX_CLAIM_RECIPIENTS)
    throw new ThreadManagementError(
      reviewers.kind === 'managers' ? 'claim_too_many_managers' : 'claim_too_many_reviewers',
      { max: MAX_CLAIM_RECIPIENTS },
    );
  return [...recipients];
};

/**
 * Whether `userId` may decide `claim` right now. A claim from before server
 * reviewers is decided by bot admins; any other by a current reviewer,
 * whose membership, roles and permissions are fetched fresh.
 */
export const canReviewClaim = async (
  bot: BaseBot,
  guildId: string,
  userId: string,
  claim: Pick<ThreadClaim, 'review_scope'>,
): Promise<boolean> => {
  if (claim.review_scope !== 'server') return bot.isAdmin(userId);
  const reviewers = claimReviewers(bot, guildId);
  const guild = await bot.client.guilds.fetch(guildId);
  const member = await currentMember(guild, userId);
  return member !== undefined && isReviewer(guild, member, reviewers);
};
