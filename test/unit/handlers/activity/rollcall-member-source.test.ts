/**
 * The Discord-backed member source behind `/activity rollcall`: role
 * expansion skips bots and lists each role's members in a stable order.
 */
import { Collection, type GuildMember } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { createGuildMemberSource } from '../../../../src/handlers/commands/activity/shared/rollcall-member-source';
import { buildGuild, buildGuildRoles } from '../../../fixtures/discord/guild-builder';
import { buildGuildMember } from '../../../fixtures/discord/member-builder';

const collect = (...members: GuildMember[]): Collection<string, GuildMember> =>
  new Collection(members.map((member) => [member.id, member]));

const guild = buildGuild({
  id: 'g-42',
  roles: buildGuildRoles({ roles: [{ id: 'r-staff', name: 'Staff' }] }),
});

describe('createGuildMemberSource', () => {
  const bob = buildGuildMember({ id: 'u-bob', displayName: 'Bob', roleIds: ['r-staff'] });
  const alice = buildGuildMember({ id: 'u-alice', displayName: 'Alice', roleIds: ['r-staff'] });
  const robot = buildGuildMember({
    id: 'u-bot',
    displayName: 'Aaa',
    roleIds: ['r-staff'],
    bot: true,
  });
  const outsider = buildGuildMember({ id: 'u-out', displayName: 'Carol' });
  const source = createGuildMemberSource(guild, collect(bob, robot, outsider, alice));

  it('carries the guild id the resolver reports on', () => {
    expect(source.guildId).toBe('g-42');
  });

  it('looks members up only among the already-fetched ones', () => {
    expect(source.getMember('u-bob')).toBe(bob);
    expect(source.getMember('u-missing')).toBeUndefined();
  });

  it('knows a role only when the guild has it', () => {
    expect(source.roleExists('r-staff')).toBe(true);
    expect(source.roleExists('r-deleted')).toBe(false);
  });

  it('lists a role without bots, ordered by display name rather than join order', () => {
    expect(source.membersOfRole('r-staff')).toEqual([alice, bob]);
  });

  it('returns nobody for a role no fetched member holds', () => {
    expect(source.membersOfRole('r-empty')).toEqual([]);
  });
});
