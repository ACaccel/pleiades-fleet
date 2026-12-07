/**
 * One-line startup summaries. A restart logs one info line per summary;
 * the per-item detail is logged at debug level where it is produced.
 */
import type { Guild } from 'discord.js';

/** `guilds: 2 (111 Alpha, 222 Beta)`: every registered guild by id and name. */
export const guildSummary = (guilds: readonly Pick<Guild, 'id' | 'name'>[]): string =>
  `guilds: ${guilds.length} (${guilds.map((guild) => `${guild.id} ${guild.name}`).join(', ')})`;

/** Handler map sizes after registration, keyed by family. */
export interface HandlerCounts {
  readonly commands: number;
  readonly buttons: number;
  readonly selects: number;
  readonly modals: number;
}

/** `handlers registered: commands 18, buttons 14, selects 3, modals 5`. */
export const handlerSummary = (counts: HandlerCounts): string =>
  `handlers registered: commands ${counts.commands}, buttons ${counts.buttons}, selects ${counts.selects}, modals ${counts.modals}`;
