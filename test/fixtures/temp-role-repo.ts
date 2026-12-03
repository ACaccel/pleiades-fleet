/**
 * `repos.tempRole` spies for the temp-role plugin and its handlers. Every
 * method succeeds by default (a created role `role-1`, no stored role, a
 * delete that removed one row, an empty listing); pass a spy to reprogram
 * one, e.g. a rejected `create` for the rollback path.
 */
import { vi, type Mock } from 'vitest';

import { ok } from '../../src/core/result';

interface TempRoleRepoSpies {
  readonly create?: Mock;
  readonly findByRoleId?: Mock;
  readonly deleteByRoleId?: Mock;
  readonly listAll?: Mock;
}

export const buildTempRoleRepos = (overrides: TempRoleRepoSpies = {}) => ({
  tempRole: {
    create: overrides.create ?? vi.fn().mockResolvedValue(ok({ role_id: 'role-1' })),
    findByRoleId: overrides.findByRoleId ?? vi.fn().mockResolvedValue(ok(undefined)),
    deleteByRoleId: overrides.deleteByRoleId ?? vi.fn().mockResolvedValue(ok(true)),
    listAll: overrides.listAll ?? vi.fn().mockResolvedValue(ok([])),
  },
});
