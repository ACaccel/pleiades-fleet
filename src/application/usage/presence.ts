/**
 * Bot presence registry writer. Each bot replaces its own entry in the usage
 * hub guild's database (`usage.hubGuildId`) with the guilds it serves, so the
 * operator digest can find every guild database and log tree to read without
 * a list of its own. Writes run one at a time, never throw, and a failing
 * streak logs once when it starts and once when it clears.
 */
import { toError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { Clock } from '../../core/time';
import type { BotPresenceRepo } from '../../persistence/repositories';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The live view of the bot the registry entry describes. */
export interface PresenceSnapshot {
  readonly name: string;
  readonly guilds: readonly { readonly id: string; readonly name: string }[];
}

export interface BotPresencePublisherDeps {
  readonly botId: string;
  /** The personality key this process runs as; `undefined` when the composition root has none. */
  readonly botKey?: string | undefined;
  readonly usageEnabled: boolean;
  readonly logDirAvailable: boolean;
  /** Opens the registry in the hub guild's database; may reject. */
  readonly store: () => Promise<BotPresenceRepo>;
  /** `undefined` until the Discord client is ready. */
  readonly snapshot: () => PresenceSnapshot | undefined;
  readonly clock: Clock;
  readonly logger: Logger;
}

export class BotPresencePublisher {
  private queue: Promise<void> = Promise.resolve();
  private failing = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  public constructor(private readonly deps: BotPresencePublisherDeps) {}

  /** Write the current entry. The returned promise never rejects. */
  public publish(): Promise<void> {
    const run = this.queue
      .then(() => this.publishOnce())
      .catch((err: unknown) => {
        this.deps.logger.warn({ err: toError(err) }, 'usage: bot presence write aborted');
      });
    this.queue = run;
    return run;
  }

  /** Rewrite the entry every `intervalMs` (daily by default) until {@link stop}. */
  public start(intervalMs: number = DAY_MS): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => void this.publish(), intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async publishOnce(): Promise<void> {
    const snapshot = this.deps.snapshot();
    if (snapshot === undefined) return;
    let error: Error | undefined;
    try {
      const saved = await (
        await this.deps.store()
      ).save({
        bot: this.deps.botId,
        ...(this.deps.botKey === undefined ? {} : { key: this.deps.botKey }),
        name: snapshot.name,
        guilds: [...snapshot.guilds].sort((a, b) => a.id.localeCompare(b.id)),
        logDirAvailable: this.deps.logDirAvailable,
        usageEnabled: this.deps.usageEnabled,
        updatedAt: this.deps.clock.nowDate(),
      });
      if (!saved.ok) error = saved.error;
    } catch (err: unknown) {
      error = toError(err);
    }
    if (error !== undefined) {
      if (!this.failing) {
        this.failing = true;
        this.deps.logger.warn({ err: error }, 'usage: bot presence write failed; retrying later');
      }
      return;
    }
    if (this.failing) {
      this.failing = false;
      this.deps.logger.info('usage: bot presence write recovered');
    }
  }
}
