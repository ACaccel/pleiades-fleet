import { describe, expect, it } from 'vitest';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { isGuildManager } from '../../../../src/application/guild-settings/authority';

const OWNER = '100000000000000001';
const MEMBER = '100000000000000002';

describe('isGuildManager', () => {
  it('treats the server owner as a manager without any permission', () => {
    expect(isGuildManager(OWNER, OWNER, new PermissionsBitField())).toBe(true);
    expect(isGuildManager(OWNER, OWNER, undefined)).toBe(true);
  });

  it.each([
    ['Manage Server', PermissionFlagsBits.ManageGuild, true],
    ['Administrator', PermissionFlagsBits.Administrator, true],
    ['only Manage Messages', PermissionFlagsBits.ManageMessages, false],
  ])('judges a member with %s', (_name, permission, expected) => {
    expect(isGuildManager(OWNER, MEMBER, new PermissionsBitField(permission))).toBe(expected);
  });

  it('denies a member whose permissions are unknown', () => {
    expect(isGuildManager(OWNER, MEMBER, null)).toBe(false);
  });
});
