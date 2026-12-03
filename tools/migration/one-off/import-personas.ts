/**
 * One-off: import the `/change_avatar` personas of the retired
 * `identity.json` (`[{ name, color_role, avatar_file }]`) and their images
 * into one server's `/settings` personas.
 *
 * Colour roles are named in the file, so they are resolved to IDs with the
 * bot's token through Discord's REST API: a name no role has imports the
 * persona without a colour, and a name several roles share stops the tool.
 * Images are validated and stored like a panel upload. Dry run by default;
 * `--apply` writes. Idempotent: a persona whose name the server already has
 * is skipped. Run it after deploying the release that reads schema
 * version 11, and restart the bot afterwards.
 *
 * Usage (from a checkout, with the bot's environment loaded):
 *   node scripts/runtime.mjs exec ts-node tools/migration/one-off/import-personas.ts \
 *     --bot <nijika|tomori> --guild <id> --identity <identity.json> [--avatars <dir>] [--apply]
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { REST, Routes } from 'discord.js';
import { z } from 'zod';

import { readDataDirectory } from '../../../src/core/config';
import {
  GUILD_IMAGE_ENTRY_LIMIT,
  GUILD_SETTINGS_SCHEMA_VERSION,
  type Persona,
} from '../../../src/core/guild-settings';
import { GuildImageStore, storedImageName } from '../../../src/infra/guild-images/store';
import { botEnv, openSettingsAccess, report } from './settings-access';

const identitySchema = z.array(
  z.object({
    name: z.string().trim().min(1).max(32),
    color_role: z.string().min(1),
    avatar_file: z.string().min(1),
  }),
);
export type IdentityEntry = z.infer<typeof identitySchema>[number];

/** Parse an `identity.json` document. */
export const parseIdentity = (value: unknown): IdentityEntry[] => identitySchema.parse(value);

/** Role IDs by role name, from the guild's role list. */
export const rolesByName = (
  roles: readonly { readonly id: string; readonly name: string }[],
): ReadonlyMap<string, readonly string[]> => {
  const byName = new Map<string, string[]>();
  for (const role of roles) byName.set(role.name, [...(byName.get(role.name) ?? []), role.id]);
  return byName;
};

export interface PersonaImportPlan {
  /** The server's personas after the import, existing ones first. */
  readonly items: readonly Persona[];
  readonly added: readonly string[];
  readonly skipped: readonly string[];
  /** Personas imported without a colour because no role has the name. */
  readonly uncoloured: readonly string[];
}

/**
 * Merge `identity` into `existing`. `images` maps each `avatar_file` to its
 * stored image name.
 *
 * @throws {Error} when a role name is ambiguous or the result exceeds the limit.
 */
export const planPersonaImport = (
  identity: readonly IdentityEntry[],
  roles: ReadonlyMap<string, readonly string[]>,
  existing: readonly Persona[],
  images: ReadonlyMap<string, string>,
): PersonaImportPlan => {
  const items = [...existing];
  const added: string[] = [];
  const skipped: string[] = [];
  const uncoloured: string[] = [];
  for (const entry of identity) {
    if (items.some((persona) => persona.name.toLowerCase() === entry.name.toLowerCase())) {
      skipped.push(entry.name);
      continue;
    }
    const matches = roles.get(entry.color_role) ?? [];
    if (matches.length > 1)
      throw new Error(`Several roles are named ${entry.color_role}; rename all but one`);
    if (matches.length === 0) uncoloured.push(entry.name);
    const avatarFile = images.get(entry.avatar_file);
    if (avatarFile === undefined) throw new Error(`No image for ${entry.avatar_file}`);
    items.push({ name: entry.name, colorRoleId: matches[0] ?? null, avatarFile });
    added.push(entry.name);
  }
  if (items.length > GUILD_IMAGE_ENTRY_LIMIT)
    throw new Error(`A server can have at most ${String(GUILD_IMAGE_ENTRY_LIMIT)} personas`);
  return { items, added, skipped, uncoloured };
};

const storedPersonas = z.object({
  cooldownMinutes: z.number(),
  items: z.array(
    z.object({ name: z.string(), colorRoleId: z.string().nullable(), avatarFile: z.string() }),
  ),
});

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      bot: { type: 'string' },
      guild: { type: 'string' },
      identity: { type: 'string' },
      avatars: { type: 'string' },
      apply: { type: 'boolean', default: false },
    },
  });
  const { bot, guild, identity: identityFile } = values;
  if (
    (bot !== 'nijika' && bot !== 'tomori') ||
    !guild ||
    !/^\d{17,20}$/.test(guild) ||
    !identityFile
  )
    throw new Error(
      'Usage: --bot <nijika|tomori> --guild <id> --identity <file> [--avatars <dir>]',
    );
  const env = botEnv(bot);
  if (env.MONGO_URI === undefined) throw new Error(`MONGO_URI is not set for ${bot}`);
  const avatars = values.avatars ?? path.join(readDataDirectory(), 'avatars');
  const identity = parseIdentity(JSON.parse(await readFile(identityFile, 'utf8')));

  const bytes = new Map<string, Buffer>();
  for (const entry of identity) {
    const file = path.join(avatars, path.basename(entry.avatar_file));
    bytes.set(entry.avatar_file, await readFile(file));
  }
  const images = new Map([...bytes].map(([file, data]) => [file, storedImageName(data)]));
  const rest = new REST({ version: '10' }).setToken(env.TOKEN);
  const roles = rolesByName(
    (await rest.get(Routes.guildRoles(guild))) as { readonly id: string; readonly name: string }[],
  );

  const access = await openSettingsAccess(env.MONGO_URI, env.CLIENT_ID);
  try {
    const stored = await access.read(guild);
    if (stored?.schemaVersion !== GUILD_SETTINGS_SCHEMA_VERSION)
      throw new Error(
        `${bot} has no version ${String(GUILD_SETTINGS_SCHEMA_VERSION)} settings in ${guild}; ` +
          'deploy this release and start the bot first',
      );
    const current = storedPersonas.parse(stored.settings.personas);
    const plan = planPersonaImport(identity, roles, current.items, images);
    report(`${values.apply ? 'Applying' : 'Dry run'}: ${bot} in ${guild}`);
    for (const name of plan.added) report(`add ${name}`);
    for (const name of plan.skipped) report(`skip ${name}: the server already has it`);
    for (const name of plan.uncoloured) report(`note ${name}: no role has its colour name`);
    if (!values.apply || plan.added.length === 0) return;
    const store = new GuildImageStore(env.CLIENT_ID);
    for (const entry of identity)
      if (plan.added.includes(entry.name))
        await store.save('personas', guild, bytes.get(entry.avatar_file)!);
    const written = await access.write(
      guild,
      stored,
      { 'personas.items': plan.items },
      'migration-import-personas',
    );
    report(written ? 'written; restart the bot to load it' : 'changed meanwhile; run again');
  } finally {
    await access.close();
  }
};

if (require.main === module) {
  main().catch((error: unknown) => {
    // last-resort: the tool's only output channel for a fatal error.
    console.error(error);
    process.exitCode = 1;
  });
}
