import type { Interaction } from 'discord.js';
import {
  ENTERTAINMENT_COMMANDS,
  type EntertainmentCommand,
  type GuildSettingsRuntime,
} from '../../core/guild-settings';

export type EntertainmentAccess =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'disabled' }
  | { readonly allowed: false; readonly reason: 'cooldown'; readonly seconds: number };

/** Expired deadlines are swept at most this often, or when the map is full. */
const SWEEP_INTERVAL_MS = 60_000;

/** Per-member command cooldowns are isolated by application, guild and command. */
export class EntertainmentGate {
  private readonly deadlines = new Map<string, number>();
  private nextSweepAt = 0;
  constructor(
    private readonly now: () => number = Date.now,
    private readonly maximum = 10000,
  ) {}
  check(
    settings: GuildSettingsRuntime,
    guildId: string,
    userId: string,
    command: EntertainmentCommand,
  ): EntertainmentAccess {
    const snapshot = settings.get(guildId);
    const preference = snapshot?.settings.entertainment[command];
    if (!preference?.enabled) return { allowed: false, reason: 'disabled' };
    if (preference.cooldownSeconds === 0) return { allowed: true };
    const now = this.now();
    const key = `${guildId}:${userId}:${command}`;
    const deadline = this.deadlines.get(key) ?? 0;
    if (deadline > now)
      return { allowed: false, reason: 'cooldown', seconds: Math.ceil((deadline - now) / 1000) };
    // Sweeping on every call made each command walk the whole map.
    if (now >= this.nextSweepAt || this.deadlines.size >= this.maximum) {
      for (const [existing, expires] of this.deadlines)
        if (expires <= now) this.deadlines.delete(existing);
      this.nextSweepAt = now + SWEEP_INTERVAL_MS;
    }
    if (this.deadlines.size >= this.maximum) {
      // Refuse new reservations until the earliest expires; eviction permits bypasses.
      const earliest = Math.min(...this.deadlines.values());
      return {
        allowed: false,
        reason: 'cooldown',
        seconds: Math.max(1, Math.ceil((earliest - now) / 1000)),
      };
    }
    this.deadlines.set(key, now + preference.cooldownSeconds * 1000);
    return { allowed: true };
  }
}

/**
 * Slash paths of the entertainment switches that are subcommands. Their
 * stored keys predate `/fun` and stay unchanged.
 */
const SUBCOMMAND_PATHS: Partial<Record<EntertainmentCommand, readonly [string, string]>> = {
  gay: ['fun', 'gay'],
  give_score: ['fun', 'score'],
};

/** Switches that are top-level slash commands; every other key is a context-menu command ID. */
const TOP_LEVEL_COMMANDS: ReadonlySet<EntertainmentCommand> = new Set(['change_avatar']);

/** The top-level command that `config.json` lists to offer `command`. */
export const entertainmentCommandName = (command: EntertainmentCommand): string =>
  SUBCOMMAND_PATHS[command]?.[0] ?? command;

export const entertainmentCommandFor = (
  interaction: Interaction,
  commandId?: string,
): EntertainmentCommand | undefined => {
  if (interaction.isChatInputCommand()) {
    const name = commandId ?? interaction.commandName;
    const subcommand = interaction.options.getSubcommand(false);
    return ENTERTAINMENT_COMMANDS.find((command) => {
      const path = SUBCOMMAND_PATHS[command];
      return path === undefined
        ? TOP_LEVEL_COMMANDS.has(command) && command === name
        : path[0] === name && path[1] === subcommand;
    });
  }
  if (!interaction.isContextMenuCommand()) return undefined;
  const name = commandId ?? interaction.commandName;
  return ENTERTAINMENT_COMMANDS.find(
    (command) =>
      SUBCOMMAND_PATHS[command] === undefined &&
      !TOP_LEVEL_COMMANDS.has(command) &&
      command === name,
  );
};
