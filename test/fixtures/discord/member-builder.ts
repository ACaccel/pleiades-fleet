/**
 * Minimal GuildMember builder. Tests need this shape to feed
 * `interaction.member` and `guild.members.cache.get`.
 */
import { vi, type Mock } from 'vitest';
import type { GuildMember, PermissionResolvable } from 'discord.js';

/** Spies on the member's role grants, for handlers that toggle a role. */
interface MemberRolesFake {
  readonly add: Mock;
  readonly remove: Mock;
}

interface BuildGuildMemberInput {
  readonly id?: string;
  readonly displayName?: string;
  readonly username?: string;
  /** Marks `user.bot`; a member is human by default. */
  readonly bot?: boolean;
  /** Permissions `permissions.has` answers from; a member holds none by default. */
  readonly permissions?: readonly PermissionResolvable[];
  readonly roleIds?: readonly string[];
  /** Spies the built member's `roles.add` / `roles.remove` write into. */
  readonly roles?: MemberRolesFake;
  /** Position of `roles.highest`, for role-hierarchy checks. */
  readonly highestRolePosition?: number;
}

export const buildMemberRoles = (): MemberRolesFake => ({
  add: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn().mockResolvedValue(undefined),
});

export const buildGuildMember = (input: BuildGuildMemberInput = {}): GuildMember => {
  const id = input.id ?? 'u-1';
  const permissions = input.permissions ?? [];
  const roleCache = new Map<string, unknown>();
  for (const rid of input.roleIds ?? []) {
    roleCache.set(rid, { id: rid });
  }
  return {
    id,
    displayName: input.displayName ?? input.username ?? 'tester',
    user: {
      id,
      username: input.username ?? 'tester',
      displayName: input.displayName ?? input.username ?? 'tester',
      bot: input.bot ?? false,
      displayAvatarURL: () => `https://cdn.example/${id}.png`,
    },
    permissions: { has: (flag: PermissionResolvable) => permissions.includes(flag) },
    roles: {
      cache: roleCache,
      highest: { position: input.highestRolePosition ?? 0 },
      ...(input.roles ?? buildMemberRoles()),
    },
  } as unknown as GuildMember;
};

const isUnknownMember = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 10007;

/**
 * A `guild.members.fetch` implementation built from a one-member lookup
 * that throws Unknown Member (10007) for users who left. A single
 * `{ user }` resolves the member or throws; a `{ user: [...] }` batch
 * resolves a map of the members found and omits the rest, as the gateway
 * does. Other lookup failures reject the batch.
 */
export const batchAwareMemberFetch =
  <M>(fetchOne: (userId: string) => Promise<M>) =>
  async ({ user }: { user: string | readonly string[] }): Promise<M | Map<string, M>> => {
    if (typeof user === 'string') return fetchOne(user);
    const found = new Map<string, M>();
    for (const userId of user) {
      try {
        found.set(userId, await fetchOne(userId));
      } catch (error: unknown) {
        if (!isUnknownMember(error)) throw error;
      }
    }
    return found;
  };
