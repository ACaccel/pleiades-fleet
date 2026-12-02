import { bindGuildContext } from '../i18n';

/**
 * Coalesces edits of a live card (a message whose buttons change shared
 * state) so a burst of presses becomes at most one edit per interval.
 * Discord allows roughly five edits per five seconds in a channel.
 */
export interface CardRefresher {
  /**
   * Redraw the card under `key`. An idle card is edited at once; while an
   * edit is in flight or the interval since the last one has not passed,
   * the request waits and only the latest `refresh` runs, once. `refresh`
   * must re-read the stored state rather than close over a snapshot.
   */
  request(key: string, refresh: () => Promise<void>): void;
  /**
   * Make `final` the card's next edit, for a closing transition: pending
   * refreshes are dropped and an edit already in flight finishes first, so
   * `final` lands after it. Later requests still run after `final` and
   * must render the stored, closed state.
   */
  settle<T>(key: string, final: () => Promise<T>): Promise<T>;
  /** Drop the pending refreshes of every key starting with `prefix`. */
  cancelAll(prefix: string): void;
}

const CARD_REFRESH_INTERVAL_MS = 3_000;

interface Slot {
  pending: (() => Promise<void>) | undefined;
  timer: NodeJS.Timeout | undefined;
  /** Settles when the edit in flight finishes; never rejects. */
  busy: Promise<void> | undefined;
  lastRunAt: number;
}

const ignore = (): void => undefined;

/**
 * In-memory {@link CardRefresher}: a restart drops pending refreshes, and
 * the next press or the closing edit redraws the card. Timers are unref'd
 * so they never hold the process open.
 */
export class CardRefreshCoalescer implements CardRefresher {
  readonly #slots = new Map<string, Slot>();
  readonly #intervalMs: number;
  readonly #onError: (error: unknown, key: string) => void;

  constructor(
    options: {
      readonly intervalMs?: number;
      /** Receives a failed refresh; `refresh` callbacks should log their own context first. */
      readonly onError?: (error: unknown, key: string) => void;
    } = {},
  ) {
    this.#intervalMs = options.intervalMs ?? CARD_REFRESH_INTERVAL_MS;
    this.#onError = options.onError ?? ignore;
  }

  request(key: string, refresh: () => Promise<void>): void {
    const slot = this.#slot(key);
    slot.pending = bindGuildContext(refresh);
    if (slot.busy === undefined && slot.timer === undefined) this.#runPending(key, slot);
  }

  async settle<T>(key: string, final: () => Promise<T>): Promise<T> {
    let slot = this.#slot(key);
    while (slot.busy !== undefined) {
      await slot.busy;
      slot = this.#slot(key);
    }
    slot.pending = undefined;
    this.#clearTimer(slot);
    const result = Promise.resolve().then(final);
    this.#occupy(key, slot, result);
    return result;
  }

  cancelAll(prefix: string): void {
    for (const [key, slot] of this.#slots) {
      if (!key.startsWith(prefix)) continue;
      slot.pending = undefined;
      this.#clearTimer(slot);
      if (slot.busy === undefined) this.#slots.delete(key);
    }
  }

  /** Keys with a pending, running or cooling-down refresh; for tests and diagnostics. */
  get size(): number {
    return this.#slots.size;
  }

  #slot(key: string): Slot {
    let slot = this.#slots.get(key);
    if (slot === undefined) {
      slot = {
        pending: undefined,
        timer: undefined,
        busy: undefined,
        lastRunAt: Number.NEGATIVE_INFINITY,
      };
      this.#slots.set(key, slot);
    }
    return slot;
  }

  #runPending(key: string, slot: Slot): void {
    const refresh = slot.pending;
    slot.pending = undefined;
    if (refresh === undefined) {
      if (this.#slots.get(key) === slot) this.#slots.delete(key);
      return;
    }
    const work = Promise.resolve()
      .then(refresh)
      .catch((error: unknown) => this.#onError(error, key));
    this.#occupy(key, slot, work);
  }

  /** Mark `work` as the card's edit in flight, then cool down before the next one. */
  #occupy(key: string, slot: Slot, work: Promise<unknown>): void {
    slot.lastRunAt = Date.now();
    const done: Promise<void> = work.then(ignore, ignore).then(() => {
      if (slot.busy !== done) return;
      slot.busy = undefined;
      if (this.#slots.get(key) !== slot) return;
      const wait = Math.max(0, slot.lastRunAt + this.#intervalMs - Date.now());
      slot.timer = setTimeout(() => {
        slot.timer = undefined;
        this.#runPending(key, slot);
      }, wait);
      slot.timer.unref();
    });
    slot.busy = done;
  }

  #clearTimer(slot: Slot): void {
    if (slot.timer !== undefined) clearTimeout(slot.timer);
    slot.timer = undefined;
  }
}
