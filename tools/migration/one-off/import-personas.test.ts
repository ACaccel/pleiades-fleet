import { describe, expect, it } from 'vitest';

import type { Persona } from '../../../src/core/guild-settings';
import { parseIdentity, planPersonaImport, rolesByName } from './import-personas';

const IMAGE = (letter: string) => `${letter.repeat(64)}.jpg`;
const identity = parseIdentity([
  { name: 'Tomori', color_role: 'Lavender', avatar_file: 'tomori.jpg' },
  { name: 'Anon', color_role: 'Pink', avatar_file: 'anon.jpg' },
  { name: 'Rana', color_role: 'Missing', avatar_file: 'rana.jpg' },
]);
const images = new Map([
  ['tomori.jpg', IMAGE('a')],
  ['anon.jpg', IMAGE('b')],
  ['rana.jpg', IMAGE('c')],
]);
const roles = rolesByName([
  { id: '300000000000000001', name: 'Lavender' },
  { id: '300000000000000002', name: 'Pink' },
]);

describe('planPersonaImport', () => {
  it('adds every persona with its role ID and stored image, in file order', () => {
    const plan = planPersonaImport(identity, roles, [], images);
    expect(plan.items).toEqual([
      { name: 'Tomori', colorRoleId: '300000000000000001', avatarFile: IMAGE('a') },
      { name: 'Anon', colorRoleId: '300000000000000002', avatarFile: IMAGE('b') },
      { name: 'Rana', colorRoleId: null, avatarFile: IMAGE('c') },
    ]);
    expect(plan.added).toEqual(['Tomori', 'Anon', 'Rana']);
    expect(plan.uncoloured).toEqual(['Rana']);
  });

  it('skips names the server already has, so a second run changes nothing', () => {
    const first = planPersonaImport(identity, roles, [], images);
    const second = planPersonaImport(identity, roles, first.items, images);
    expect(second.items).toEqual(first.items);
    expect(second.added).toEqual([]);
    expect(second.skipped).toEqual(['Tomori', 'Anon', 'Rana']);
  });

  it('keeps existing personas first and matches names regardless of case', () => {
    const existing: Persona[] = [{ name: 'anon', colorRoleId: null, avatarFile: IMAGE('d') }];
    const plan = planPersonaImport(identity, roles, existing, images);
    expect(plan.items.map((persona) => persona.name)).toEqual(['anon', 'Tomori', 'Rana']);
    expect(plan.skipped).toEqual(['Anon']);
  });

  it('stops on an ambiguous role name or more than 25 personas', () => {
    const twice = rolesByName([
      { id: '1', name: 'Pink' },
      { id: '2', name: 'Pink' },
    ]);
    expect(() => planPersonaImport(identity, twice, [], images)).toThrow(/Several roles/);
    const full: Persona[] = Array.from({ length: 24 }, (_, index) => ({
      name: `P${String(index)}`,
      colorRoleId: null,
      avatarFile: IMAGE('e'),
    }));
    expect(() => planPersonaImport(identity, roles, full, images)).toThrow(/at most 25/);
  });

  it('rejects a malformed identity file', () => {
    expect(() => parseIdentity([{ name: '', color_role: 'x', avatar_file: 'y' }])).toThrow();
    expect(() => parseIdentity({})).toThrow();
  });
});
