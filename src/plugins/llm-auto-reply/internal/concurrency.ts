/**
 * Plugin-wide cap on reply attempts running at once. A caller that cannot
 * acquire a slot drops its attempt rather than queueing, so a flood of
 * messages cannot build a backlog against the self-hosted LLM endpoint.
 */
export class ConcurrencyGate {
  private active = 0;

  /** @param limit Maximum simultaneous attempts; must be at least 1. */
  public constructor(private readonly limit: number) {}

  /** Take a slot if one is free. Every `true` must be paired with {@link release}. */
  public tryAcquire(): boolean {
    if (this.active >= this.limit) return false;
    this.active += 1;
    return true;
  }

  /** Return a slot taken by {@link tryAcquire}. */
  public release(): void {
    if (this.active > 0) this.active -= 1;
  }
}
