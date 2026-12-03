/** Reading user and role selects from a submitted modal, refusing forged values. */
import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import {
  roleSelectLabel,
  selectedIds,
  userSelectLabel,
} from '../../../../src/infra/discord/modal-select';

const fields = (entries: Record<string, { type: number; values?: unknown[] }>) => ({
  fields: new Map(Object.entries(entries).map(([id, field]) => [id, { customId: id, ...field }])),
});

const A = '100000000000000001';
const B = '100000000000000002';

describe('selectedIds', () => {
  it('returns the chosen IDs once each, in order', () => {
    const submitted = fields({ users: { type: ComponentType.UserSelect, values: [B, A, B] } });
    expect(selectedIds(submitted as never, 'users', ComponentType.UserSelect, 25)).toEqual([B, A]);
  });

  it('reads an absent or empty select as nothing chosen', () => {
    expect(selectedIds(fields({}) as never, 'roles', ComponentType.RoleSelect, 25)).toEqual([]);
    const empty = fields({ roles: { type: ComponentType.RoleSelect, values: [] } });
    expect(selectedIds(empty as never, 'roles', ComponentType.RoleSelect, 25)).toEqual([]);
  });

  it.each([
    ['another component type', { type: ComponentType.RoleSelect, values: [A] }],
    ['a text input', { type: ComponentType.TextInput }],
    ['too many values', { type: ComponentType.UserSelect, values: [A, B] }],
    ['a value that is not a snowflake', { type: ComponentType.UserSelect, values: ['x'] }],
  ])('refuses %s', (_label, field) => {
    expect(
      selectedIds(fields({ users: field }) as never, 'users', ComponentType.UserSelect, 1),
    ).toBeUndefined();
  });
});

describe('select labels', () => {
  it('requires a choice only when the minimum is above zero', () => {
    const required = roleSelectLabel({ id: 'r', label: 'Roles', min: 1, max: 25 }).toJSON();
    const optional = userSelectLabel({ id: 'u', label: 'Users', min: 0, max: 5 }).toJSON();
    expect(required.component).toMatchObject({
      custom_id: 'r',
      min_values: 1,
      max_values: 25,
      required: true,
    });
    expect(optional.component).toMatchObject({
      custom_id: 'u',
      min_values: 0,
      max_values: 5,
      required: false,
    });
  });
});
