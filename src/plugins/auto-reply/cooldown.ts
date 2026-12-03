/** Expired reservations are swept at most this often, or when the map is full. */
const SWEEP_INTERVAL_MS = 60_000;
const MAX_ENTRIES = 4096;

/** Bounded reservations prevent concurrent sends from bypassing a channel cooldown. */
export class ReplyCooldown {
  private readonly entries = new Map<string, { busy: boolean; until: number }>();
  private nextSweepAt = 0;

  public clear(): void {
    this.entries.clear();
  }

  public reserve(key: string, milliseconds: number): (() => void) | undefined {
    if (milliseconds <= 0) return () => {};
    const now = Date.now();
    const current = this.entries.get(key);
    if (current !== undefined && !current.busy && current.until <= now) this.entries.delete(key);
    // Sweeping on every message made each reply walk the whole map.
    if (now >= this.nextSweepAt || this.entries.size >= MAX_ENTRIES) {
      for (const [entryKey, entry] of this.entries) {
        if (!entry.busy && entry.until <= now) this.entries.delete(entryKey);
      }
      this.nextSweepAt = now + SWEEP_INTERVAL_MS;
    }
    if (this.entries.has(key) || this.entries.size >= MAX_ENTRIES) return undefined;
    const entry = { busy: true, until: now + milliseconds };
    this.entries.set(key, entry);
    return () => {
      entry.busy = false;
      entry.until = Date.now() + milliseconds;
    };
  }
}
