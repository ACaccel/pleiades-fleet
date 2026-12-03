import type { GuildMember } from 'discord.js';

/**
 * Maximum unique (non-bot) members a single `/activity rollcall` may target after
 * role expansion and de-duplication, matching the project's feature-ceiling
 * convention (e.g. `MAX_TEMP_ROLE_DAYS`). Beyond it the command rejects so
 * one command cannot ping an unbounded crowd.
 */
export const ROLL_CALL_MAX_TARGETS = 50;

/** Minimal member shape the resolver depends on; `GuildMember` in
 *  production, a plain stub in tests so no live client is needed. */
export interface MemberLike {
  readonly id: string;
}

/** The members and roles a roll call names, each de-duplicated in order. */
export interface RollCallSelection {
  readonly userIds: readonly string[];
  readonly roleIds: readonly string[];
}

/**
 * Member-lookup seam injected by the handler so the resolver stays pure and
 * client-free. The handler's implementation excludes bots and orders each
 * role's members; the resolver only sequences and de-dupes.
 */
export interface MemberSource<M extends MemberLike = GuildMember> {
  readonly guildId: string;
  getMember(userId: string): M | undefined;
  roleExists(roleId: string): boolean;
  /** Non-bot members holding the role, already ordered by the caller. */
  membersOfRole(roleId: string): M[];
}

/** Discriminated result of resolving the chosen members and roles. */
export type ResolveTargetsOutcome<M extends MemberLike = GuildMember> =
  | { readonly status: 'ok'; readonly members: M[] }
  | { readonly status: 'everyone_not_allowed' }
  | { readonly status: 'user_not_found'; readonly id: string }
  | { readonly status: 'role_no_members'; readonly id: string }
  | { readonly status: 'empty' }
  | { readonly status: 'too_many'; readonly count: number; readonly max: number };

/**
 * Resolve the chosen members and roles into a de-duplicated member list,
 * expanding each role to its members. Chosen members keep their order and
 * come first; role members follow in role order; a member named more than
 * once appears once. The first specific failure (`@everyone`, unresolved
 * user, empty/unknown role) wins over the size cap.
 */
export const resolveRollCallTargets = <M extends MemberLike>(
  parsed: RollCallSelection,
  source: MemberSource<M>,
  maxTargets: number,
): ResolveTargetsOutcome<M> => {
  // `@everyone` / `@here` is the role whose id equals the guild id.
  if (parsed.roleIds.includes(source.guildId)) {
    return { status: 'everyone_not_allowed' };
  }

  const seen = new Set<string>();
  const members: M[] = [];
  const addUnseen = (member: M): void => {
    if (!seen.has(member.id)) {
      seen.add(member.id);
      members.push(member);
    }
  };

  for (const userId of parsed.userIds) {
    const member = source.getMember(userId);
    if (!member) {
      return { status: 'user_not_found', id: userId };
    }
    addUnseen(member);
  }

  for (const roleId of parsed.roleIds) {
    if (!source.roleExists(roleId)) {
      return { status: 'role_no_members', id: roleId };
    }
    const roleMembers = source.membersOfRole(roleId);
    if (roleMembers.length === 0) {
      return { status: 'role_no_members', id: roleId };
    }
    roleMembers.forEach(addUnseen);
  }

  if (members.length === 0) {
    return { status: 'empty' };
  }
  if (members.length > maxTargets) {
    return { status: 'too_many', count: members.length, max: maxTargets };
  }

  return { status: 'ok', members };
};
