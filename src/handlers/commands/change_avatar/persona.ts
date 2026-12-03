import { DiscordAPIError, RESTJSONErrorCodes, type GuildMember } from 'discord.js';

import type { Persona } from '../../../core/guild-settings';

/** The persona named `name` (case-insensitively), as members pick it. */
export const findPersona = (personas: readonly Persona[], name: string): Persona | undefined => {
  const wanted = name.trim().toLowerCase();
  return personas.find((persona) => persona.name.toLowerCase() === wanted);
};

/** Autocomplete choices: personas whose name contains what the member typed. */
export const personaSuggestions = (
  personas: readonly Persona[],
  typed: string,
): { name: string; value: string }[] => {
  const query = typed.trim().toLowerCase();
  return personas
    .filter((persona) => persona.name.toLowerCase().includes(query))
    .map((persona) => ({ name: persona.name, value: persona.name }));
};

/** Discord refuses profile changes that come too fast. */
export const isAvatarRateLimit = (error: unknown): boolean =>
  error instanceof DiscordAPIError &&
  (error.status === 429 || error.code === RESTJSONErrorCodes.InvalidFormBodyOrContentType);

/**
 * Swap the bot's persona colour role: drop the other personas' colour
 * roles it holds, keeping unrelated roles, then add the new one when it
 * still exists.
 */
export const swapColorRole = async (
  me: GuildMember,
  persona: Persona,
  personas: readonly Persona[],
): Promise<void> => {
  const colours = new Set(personas.flatMap((entry) => entry.colorRoleId ?? []));
  const stale = me.roles.cache.filter(
    (role) => colours.has(role.id) && role.id !== persona.colorRoleId,
  );
  if (stale.size > 0) await me.roles.remove([...stale.keys()]);
  const next = persona.colorRoleId ? me.guild.roles.cache.get(persona.colorRoleId) : undefined;
  if (next !== undefined && !me.roles.cache.has(next.id)) await me.roles.add(next);
};
