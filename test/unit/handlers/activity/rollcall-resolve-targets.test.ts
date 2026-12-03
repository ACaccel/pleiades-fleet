import { describe, expect, it } from 'vitest';

import {
  ROLL_CALL_MAX_TARGETS,
  resolveRollCallTargets,
  type MemberLike,
  type MemberSource,
} from '../../../../src/handlers/commands/activity/shared/rollcall-resolve-targets';
import {
  rollCallOutcomeReply,
  type RollCallFailure,
} from '../../../../src/handlers/commands/activity/shared/rollcall-outcome-reply';

/** Minimal member stub; the resolver only reads `id`. */
const member = (id: string): MemberLike => ({ id });

/** The members and roles chosen in the form. */
const pick = (userIds: string[], roleIds: string[] = []) => ({ userIds, roleIds });

interface SourceFixture {
  readonly guildId?: string;
  readonly users?: Record<string, MemberLike>;
  /** roleId -> members (already bot-filtered & ordered, as the handler does). */
  readonly roles?: Record<string, MemberLike[]>;
}

const makeSource = (fixture: SourceFixture): MemberSource<MemberLike> => {
  const roles = fixture.roles ?? {};
  return {
    guildId: fixture.guildId ?? '999',
    getMember: (userId) => fixture.users?.[userId],
    roleExists: (roleId) => Object.prototype.hasOwnProperty.call(roles, roleId),
    membersOfRole: (roleId) => roles[roleId] ?? [],
  };
};

const ids = (members: readonly MemberLike[]): string[] => members.map((m) => m.id);

describe('resolveRollCallTargets', () => {
  const baseFixture: SourceFixture = {
    guildId: '999',
    users: { '1': member('1'), '2': member('2') },
    roles: {
      '10': [member('3'), member('4')],
      '20': [member('2'), member('5')],
      '40': [member('4'), member('6')],
      '30': [],
    },
  };

  it('resolves chosen members in order', () => {
    const outcome = resolveRollCallTargets(
      pick(['1', '2']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') expect(ids(outcome.members)).toEqual(['1', '2']);
  });

  it('expands a role to its members', () => {
    const outcome = resolveRollCallTargets(
      pick([], ['10']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') expect(ids(outcome.members)).toEqual(['3', '4']);
  });

  it('blocks @everyone (role id equal to the guild id)', () => {
    const outcome = resolveRollCallTargets(
      pick([], ['999']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome.status).toBe('everyone_not_allowed');
  });

  it('reports user_not_found with the offending id', () => {
    const outcome = resolveRollCallTargets(
      pick(['1', '7']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome).toEqual({ status: 'user_not_found', id: '7' });
  });

  it('reports role_no_members for a non-existent role', () => {
    const outcome = resolveRollCallTargets(
      pick([], ['77']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome).toEqual({ status: 'role_no_members', id: '77' });
  });

  it('reports role_no_members for a role with no callable members', () => {
    const outcome = resolveRollCallTargets(
      pick([], ['30']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome).toEqual({ status: 'role_no_members', id: '30' });
  });

  it('de-duplicates a member referenced both directly and via a role', () => {
    const outcome = resolveRollCallTargets(
      pick(['2'], ['20']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') expect(ids(outcome.members)).toEqual(['2', '5']);
  });

  it('de-duplicates a member shared across two roles', () => {
    const outcome = resolveRollCallTargets(
      pick([], ['10', '40']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') expect(ids(outcome.members)).toEqual(['3', '4', '6']);
  });

  it('merges users and roles under the cap', () => {
    const outcome = resolveRollCallTargets(
      pick(['1'], ['10']),
      makeSource(baseFixture),
      ROLL_CALL_MAX_TARGETS,
    );
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') expect(ids(outcome.members)).toEqual(['1', '3', '4']);
  });

  it('accepts a final count exactly at the cap', () => {
    const outcome = resolveRollCallTargets(pick([], ['10']), makeSource(baseFixture), 2);
    expect(outcome.status).toBe('ok');
  });

  it('rejects a final count over the cap with too_many', () => {
    const outcome = resolveRollCallTargets(pick([], ['10']), makeSource(baseFixture), 1);
    expect(outcome).toEqual({ status: 'too_many', count: 2, max: 1 });
  });

  it('prefers a specific failure over the size cap', () => {
    // '7' is unknown; even though the role would also blow a cap of 1, the
    // specific user_not_found must win.
    const outcome = resolveRollCallTargets(pick(['7'], ['10']), makeSource(baseFixture), 1);
    expect(outcome).toEqual({ status: 'user_not_found', id: '7' });
  });
});

describe('rollCallOutcomeReply', () => {
  const cases: ReadonlyArray<{
    outcome: RollCallFailure;
    key: string;
    params?: Record<string, string | number>;
  }> = [
    { outcome: { status: 'everyone_not_allowed' }, key: 'replies:roll_call.everyone_not_allowed' },
    {
      outcome: { status: 'user_not_found', id: '7' },
      key: 'replies:roll_call.user_not_found',
      params: { id: '7' },
    },
    {
      outcome: { status: 'role_no_members', id: '9' },
      key: 'replies:roll_call.role_no_members',
      params: { id: '9' },
    },
    { outcome: { status: 'empty' }, key: 'replies:roll_call.no_valid_id' },
    {
      outcome: { status: 'too_many', count: 60, max: 50 },
      key: 'replies:roll_call.too_many_targets',
      params: { count: 60, max: 50 },
    },
  ];

  it.each(cases)('maps $outcome.status to its translator key', ({ outcome, key, params }) => {
    expect(rollCallOutcomeReply(outcome)).toEqual(params ? { key, params } : { key });
  });
});
