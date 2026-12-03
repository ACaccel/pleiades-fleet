import { describe, expect, it, vi } from 'vitest';
import { Collection, DiscordAPIError, type GuildMember } from 'discord.js';

import type { Persona } from '../../../../src/core/guild-settings';
import {
  findPersona,
  isAvatarRateLimit,
  personaSuggestions,
  swapColorRole,
} from '../../../../src/handlers/commands/change_avatar/persona';

const IMAGE = `${'a'.repeat(64)}.png`;
const PERSONAS: Persona[] = [
  { name: 'Tomori', colorRoleId: 'r-tomori', avatarFile: IMAGE },
  { name: 'Anon', colorRoleId: 'r-anon', avatarFile: IMAGE },
  { name: 'Rana', colorRoleId: null, avatarFile: IMAGE },
];

const member = (held: readonly string[], existing: readonly string[]) => {
  const cache = new Collection(held.map((id) => [id, { id }]));
  const add = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const me = {
    roles: { cache, add, remove },
    guild: { roles: { cache: new Collection(existing.map((id) => [id, { id }])) } },
  } as unknown as GuildMember;
  return { me, add, remove };
};

describe('persona lookup', () => {
  it('finds a persona by name regardless of case and surrounding space', () => {
    expect(findPersona(PERSONAS, ' anon ')?.name).toBe('Anon');
    expect(findPersona(PERSONAS, 'Taki')).toBeUndefined();
  });
  it('suggests personas containing what was typed', () => {
    expect(personaSuggestions(PERSONAS, 'an')).toEqual([
      { name: 'Anon', value: 'Anon' },
      { name: 'Rana', value: 'Rana' },
    ]);
    expect(personaSuggestions([], '')).toEqual([]);
  });
});

describe('swapColorRole', () => {
  it("drops the other personas' colours, keeps unrelated roles and adds the new one", async () => {
    const { me, add, remove } = member(['r-anon', 'r-staff'], ['r-tomori', 'r-anon']);
    await swapColorRole(me, PERSONAS[0]!, PERSONAS);
    expect(remove).toHaveBeenCalledWith(['r-anon']);
    expect(add).toHaveBeenCalledWith({ id: 'r-tomori' });
  });
  it('adds nothing for a persona without a colour or whose role was deleted', async () => {
    const plain = member(['r-tomori'], ['r-tomori']);
    await swapColorRole(plain.me, PERSONAS[2]!, PERSONAS);
    expect(plain.remove).toHaveBeenCalledWith(['r-tomori']);
    expect(plain.add).not.toHaveBeenCalled();
    const deleted = member([], []);
    await swapColorRole(deleted.me, PERSONAS[0]!, PERSONAS);
    expect(deleted.remove).not.toHaveBeenCalled();
    expect(deleted.add).not.toHaveBeenCalled();
  });
});

describe('isAvatarRateLimit', () => {
  const error = (status: number, code: number) =>
    new DiscordAPIError({ code, message: 'x' }, code, status, 'PATCH', '/x', {});
  it('recognizes Discord refusing a fast profile change', () => {
    expect(isAvatarRateLimit(error(429, 0))).toBe(true);
    expect(isAvatarRateLimit(error(400, 50035))).toBe(true);
    expect(isAvatarRateLimit(error(403, 50013))).toBe(false);
    expect(isAvatarRateLimit(new Error('network'))).toBe(false);
  });
});
