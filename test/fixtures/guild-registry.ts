/**
 * Typed `GuildRegistry` stand-in for plugin and handler tests.
 *
 * The registry answers three questions: which repos a guild has, which
 * channel is configured under a symbolic name, and which guilds exist.
 * Tests used to rebuild that three-method object (or cast a partial one)
 * in every file. The single cast to `Repos` lives here, so a test passes
 * only the repos its code reads.
 */
import type { Channel } from 'discord.js';

import type { GuildRegistry } from '../../src/bot/guild-registry';
import type { Repos } from '../../src/persistence/repositories';

interface GuildRegistryInput {
  /** Repos per guild id; omitted, no guild has a database hookup. */
  readonly repos?: (guildId: string) => unknown;
  /** Configured channel per guild and symbolic name; omitted, none is set. */
  readonly channels?: (guildId: string, name: string) => Channel | undefined;
  /** Known guild ids; omitted, none. */
  readonly guildIds?: readonly string[];
}

export const buildGuildRegistry = (input: GuildRegistryInput = {}): GuildRegistry => ({
  getRepos: (guildId) => input.repos?.(guildId) as Repos | undefined,
  getChannel: (guildId, name) => input.channels?.(guildId, name),
  listGuildIds: () => input.guildIds ?? [],
});
