/**
 * Per-key reply cooldown for the LLM auto-reply plugin. The key is a channel
 * id for the automatic-reply gap and a user id for the @-mention rate limit.
 *
 * Enforces a minimum gap between two consecutive replies for the same key so
 * the bot cannot post back-to-back replies. An @-mention reply skips the
 * channel {@link isReady} check but still calls {@link record}, so a
 * following automatic reply still observes the gap.
 *
 * Timestamps are supplied by the caller (the triggering message's
 * creation time) rather than read from a clock here, keeping the tracker
 * pure and deterministic to test.
 */
/** Entry count above which {@link ReplyCooldown.record} drops expired keys. */
const PRUNE_THRESHOLD = 1024;

export class ReplyCooldown {
  /** key -> timestamp (ms) of the last recorded reply. */
  private readonly lastReplyAt = new Map<string, number>();

  /**
   * @param cooldownMs Minimum gap between replies for one key.
   *   `<= 0` disables the cooldown (every channel is always ready).
   */
  public constructor(private readonly cooldownMs: number) {}

  /** Whether enough time has elapsed since the last reply for `key`. */
  public isReady(key: string, now: number): boolean {
    if (this.cooldownMs <= 0) return true;
    const last = this.lastReplyAt.get(key);
    return last === undefined || now - last >= this.cooldownMs;
  }

  /**
   * Record a reply for `key` at `now`. Monotonic: a smaller (out-of-order)
   * timestamp never regresses a later one, so an interleaved older message
   * cannot shorten the cooldown. Keys whose cooldown has already elapsed are
   * dropped once the map grows large, so a stream of distinct users cannot
   * grow it without bound.
   */
  public record(key: string, now: number): void {
    if (this.cooldownMs <= 0) return;
    const last = this.lastReplyAt.get(key);
    if (last === undefined || now > last) {
      this.lastReplyAt.set(key, now);
    }
    if (this.lastReplyAt.size > PRUNE_THRESHOLD) this.prune(now);
  }

  private prune(now: number): void {
    for (const [key, at] of this.lastReplyAt) {
      if (now - at >= this.cooldownMs) this.lastReplyAt.delete(key);
    }
  }
}
