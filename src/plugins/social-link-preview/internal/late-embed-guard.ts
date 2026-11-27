/**
 * Re-suppress an original message whose auto-embed arrives after it was
 * suppressed.
 *
 * Discord unfurls links asynchronously. When the preview is posted before
 * the unfurl finishes, the SUPPRESS_EMBEDS flag set at that point does not
 * reliably hide the embed Discord attaches later, so the original keeps its
 * own preview next to the bot's. Each suppressed original is therefore
 * watched briefly, and a `messageUpdate` that adds embeds to it is answered
 * with another suppression.
 *
 * Only an update that adds embeds counts: the update Discord sends for the
 * suppression itself does not, so the guard cannot feed itself. Attempts
 * per message are capped as a further bound.
 */
import { DiscordAPIError, RESTJSONErrorCodes, type Message, type PartialMessage } from 'discord.js';

import type { Clock } from '../../../core/time';
import { logError, type Logger } from '../../../core/logger';

/** Covers a slow unfurl; Discord usually attaches the embed within seconds. */
const WATCH_TTL_MS = 60 * 1000;
const MAX_WATCHED = 1000;
const MAX_ATTEMPTS = 3;

const LOG_RESUPPRESSED =
  'social-link-preview: auto-embed arrived after suppression; suppressed again';

interface Watch {
  readonly expiresAt: number;
  attempts: number;
}

interface LateEmbedGuardDeps {
  readonly clock: Clock;
  readonly logger: Logger;
}

type AnyMessage = Message | PartialMessage;

const isUnknownMessage = (err: unknown): boolean =>
  err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownMessage;

export class LateEmbedGuard {
  /** Insertion order is expiry order, because every watch has the same TTL. */
  private readonly watched = new Map<string, Watch>();

  public constructor(private readonly deps: LateEmbedGuardDeps) {}

  /** Start watching `messageId`, which is being suppressed now. */
  public watch(messageId: string): void {
    this.prune();
    this.watched.delete(messageId);
    this.watched.set(messageId, {
      expiresAt: this.deps.clock.now() + WATCH_TTL_MS,
      attempts: 0,
    });
  }

  /** Stop watching `messageId`, e.g. because its suppression failed. */
  public forget(messageId: string): void {
    this.watched.delete(messageId);
  }

  /** Suppress again when an update adds embeds to a watched message. */
  public async handleUpdate(before: AnyMessage, after: AnyMessage): Promise<void> {
    this.prune();
    const watch = this.watched.get(after.id);
    if (watch === undefined) return;
    if (after.embeds.length <= before.embeds.length) return;

    watch.attempts += 1;
    if (watch.attempts >= MAX_ATTEMPTS) this.watched.delete(after.id);
    try {
      await after.suppressEmbeds(true);
      this.deps.logger.debug(
        { guildId: after.guildId, channelId: after.channelId, messageId: after.id },
        LOG_RESUPPRESSED,
      );
    } catch (err: unknown) {
      this.watched.delete(after.id);
      if (!isUnknownMessage(err)) logError(this.deps.logger, after.guildId, err);
    }
  }

  /** Drop expired watches from the front, then the oldest beyond the cap. */
  private prune(): void {
    const now = this.deps.clock.now();
    for (const [id, watch] of this.watched) {
      if (watch.expiresAt > now && this.watched.size <= MAX_WATCHED) break;
      this.watched.delete(id);
    }
  }
}
