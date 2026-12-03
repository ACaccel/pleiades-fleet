/**
 * In-memory index of the `/vote timeout` punishments in force, keyed by guild
 * and member, for the hot path that gates every message and interaction.
 *
 * Persisted votes rebuild it after a restart (see `rebootModerationVotes`);
 * votes of personalities without server settings live here only. Expired
 * entries are ignored on read and pruned whenever an entry is added.
 */

/**
 * How a passed vote punished its target: a Discord timeout, or, when the
 * target cannot be timed out, deletion of every new message in the guild.
 */
export type PunishMode = 'timeout' | 'message_ban';

export interface MemberPunishment {
  readonly guildId: string;
  readonly userId: string;
  readonly mode: PunishMode;
  /** Epoch milliseconds the punishment ends. */
  readonly until: number;
}

interface Entry {
  /** Interactions with this bot are refused until then, whatever the mode. */
  readonly restrictedUntil: number;
  /** New messages are deleted until then; 0 when only timeouts applied. */
  readonly messagesBlockedUntil: number;
}

const keyOf = (guildId: string, userId: string): string => `${guildId}:${userId}`;

export class MemberPunishments {
  readonly #entries = new Map<string, Entry>();

  public constructor(private readonly now: () => number = Date.now) {}

  /** Record a punishment; overlapping ones keep the later end of each kind. */
  public add(punishment: MemberPunishment): void {
    this.prune();
    if (punishment.until <= this.now()) return;
    const key = keyOf(punishment.guildId, punishment.userId);
    const current = this.#entries.get(key);
    this.#entries.set(key, {
      restrictedUntil: Math.max(current?.restrictedUntil ?? 0, punishment.until),
      messagesBlockedUntil: Math.max(
        current?.messagesBlockedUntil ?? 0,
        punishment.mode === 'message_ban' ? punishment.until : 0,
      ),
    });
  }

  /** When the member's restriction in this guild ends, or `undefined` when none is in force. */
  public restrictedUntil(guildId: string, userId: string): number | undefined {
    const entry = this.live(guildId, userId);
    return entry?.restrictedUntil;
  }

  /** Whether the member's new messages in this guild must be deleted now. */
  public messagesBlocked(guildId: string, userId: string): boolean {
    const entry = this.live(guildId, userId);
    return entry !== undefined && entry.messagesBlockedUntil > this.now();
  }

  /** True when no punishment is recorded, so callers can skip costlier lookups. */
  public isEmpty(): boolean {
    return this.#entries.size === 0;
  }

  private live(guildId: string, userId: string): Entry | undefined {
    if (this.#entries.size === 0) return undefined;
    const key = keyOf(guildId, userId);
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.restrictedUntil > this.now()) return entry;
    this.#entries.delete(key);
    return undefined;
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.#entries) {
      if (entry.restrictedUntil <= now) this.#entries.delete(key);
    }
  }
}
