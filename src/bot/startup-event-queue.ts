import type { Logger } from '../core/logger';

/** Events held at once before the oldest is dropped, so a stalled startup cannot grow memory. */
const MAX_HELD_STARTUP_EVENTS = 1000;

/** What to do with an event that cannot wait for the release. */
export interface StartupEventExpiry {
  /** How long the event may be held. */
  readonly afterMs: number;
  /** Runs instead of the event when it expires or is dropped for space. */
  readonly onExpire: () => void | Promise<void>;
}

interface HeldEvent {
  readonly run: () => unknown;
  readonly onExpire?: () => void | Promise<void>;
  timer?: NodeJS.Timeout;
}

/**
 * Holds the Discord events that arrive between the gateway becoming ready and
 * the bot being able to serve them (guild repositories connected, settings
 * loaded, handlers registered), then runs them in arrival order.
 *
 * The gateway replays everything it buffered while connecting the moment it
 * turns ready, which is before the per-guild databases are connected. Running
 * those events at once would make every database-backed check fail, so they
 * wait here instead of being lost.
 *
 * The queue exists only for startup: after {@link release} or {@link discard}
 * nothing is held again. Release must happen when the startup phase ends,
 * whether or not it succeeded, so a guild whose database stays down falls back
 * to the ordinary per-guild failure handling instead of stalling every guild.
 */
export class StartupEventQueue {
  private held: HeldEvent[] | undefined = [];
  private dropped = 0;

  public constructor(
    private readonly logger: Logger,
    private readonly maxHeld: number = MAX_HELD_STARTUP_EVENTS,
  ) {}

  /** True until the queue is released or discarded. */
  public get holding(): boolean {
    return this.held !== undefined;
  }

  /**
   * Hold `run` until release. With `expiry`, an event still held after
   * `afterMs` is answered by `onExpire` and never runs.
   *
   * @throws {TypeError} when called after release or discard; callers check {@link holding}.
   */
  public hold(run: () => unknown, expiry?: StartupEventExpiry): void {
    const held = this.held;
    if (held === undefined) {
      throw new TypeError('StartupEventQueue.hold: the queue is no longer holding events.');
    }
    const entry: HeldEvent = { run, ...(expiry ? { onExpire: expiry.onExpire } : {}) };
    if (expiry !== undefined) {
      entry.timer = setTimeout(() => {
        const index = held.indexOf(entry);
        if (index < 0) return;
        held.splice(index, 1);
        this.settle(expiry.onExpire);
      }, expiry.afterMs);
    }
    held.push(entry);
    if (held.length > this.maxHeld) {
      const oldest = held.shift();
      if (oldest !== undefined) {
        clearTimeout(oldest.timer);
        if (oldest.onExpire !== undefined) this.settle(oldest.onExpire);
      }
      if (this.dropped === 0) {
        this.logger.warn(
          { maxHeld: this.maxHeld },
          'startup event queue is full; dropping the oldest held events',
        );
      }
      this.dropped += 1;
    }
  }

  /**
   * Start every held event in arrival order and stop holding. The events are
   * started in one synchronous pass, as the gateway would have delivered them,
   * so nothing arriving later can overtake them. Safe to call more than once.
   */
  public release(): void {
    const held = this.held;
    if (held === undefined) return;
    this.held = undefined;
    if (held.length > 0 || this.dropped > 0) {
      const counts = { released: held.length, dropped: this.dropped };
      if (this.dropped > 0) {
        this.logger.warn(counts, 'startup events released; some were dropped');
      } else {
        this.logger.info(counts, 'startup events released');
      }
    }
    for (const entry of held) {
      clearTimeout(entry.timer);
      this.settle(entry.run);
    }
  }

  /** Forget every held event without running it; used on shutdown. */
  public discard(): void {
    for (const entry of this.held ?? []) clearTimeout(entry.timer);
    this.held = undefined;
  }

  /** Runs one callback; a failure is logged so it cannot stop the rest. */
  private settle(callback: () => unknown): void {
    void (async () => callback())().catch((err: unknown) => {
      this.logger.error({ err }, 'held startup event failed');
    });
  }
}
