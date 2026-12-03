/**
 * Operator-config parsing for `/role sync`'s `level_roles` block, which an
 * absent block leaves unused and a malformed one reports.
 */
import { describe, expect, it, vi } from 'vitest';

import { parseUpdateRoleConfig } from '../../../src/handlers/commands/role/shared/level-roles-config';

describe('parseUpdateRoleConfig', () => {
  it('accepts a well-formed level_roles map', () => {
    const levelRoles = { level_1: '100000000000000001', level_10: '100000000000000002' };
    expect(parseUpdateRoleConfig({ level_roles: levelRoles })?.level_roles).toEqual(levelRoles);
  });

  it('returns undefined when the block is absent', () => {
    expect(parseUpdateRoleConfig({})).toBeUndefined();
  });

  it('returns undefined for a malformed block a property check would have accepted', () => {
    // `'level_roles' in bot.config` was true for both of these, and the
    // failure then surfaced deep inside the role loop.
    expect(parseUpdateRoleConfig({ level_roles: 42 })).toBeUndefined();
    expect(parseUpdateRoleConfig({ level_roles: { not_a_level: 'Role' } })).toBeUndefined();
    expect(parseUpdateRoleConfig({ level_roles: { level_1: '' } })).toBeUndefined();
  });

  it('rejects a role name in place of a role ID and reports it', () => {
    const onInvalid = vi.fn();
    expect(
      parseUpdateRoleConfig({ level_roles: { level_1: 'Rookie' } }, onInvalid),
    ).toBeUndefined();
    expect(onInvalid).toHaveBeenCalledOnce();
  });
});
