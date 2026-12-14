/**
 * Re-suppress an original message whose auto-embed arrives after it was
 * suppressed.
 *
 * Discord unfurls links asynchronously. When the preview is posted before
 * the unfurl finishes, the SUPPRESS_EMBEDS flag set at that point does not
 * reliably hide the embed Discord attaches later, so the original keeps its
 * own preview next to the bot's. Each suppressed original is therefore
 * watched briefly, and a `messageUpdate` that leaves it showing embeds is
 * answered with another suppression.
 *
 * "Showing embeds" means embeds are present and the SUPPRESS_EMBEDS flag is
 * clear. The late unfurl can clear the flag without changing the embed
 * count (the embed was already cached when the original was suppressed), so
 * comparing counts with the previous snapshot misses it. The update Discord
 * sends for a suppression carries the flag, so the guard cannot feed
 * itself; attempts per message are capped as a further bound.
 */
import {
  DiscordAPIError,
  MessageFlags,
  RESTJSONErrorCodes,
  type Message,
  type PartialMessage,
} from 'discord.js';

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

const showsEmbeds = (message: AnyMessage): boolean =>
  message.embeds.length > 0 && !message.flags.has(MessageFlags.SuppressEmbeds);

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

  /** Suppress again when an update leaves a watched message showing embeds. */
  public async handleUpdate(after: AnyMessage): Promise<void> {
    this.prune();
    const watch = this.watched.get(after.id);
    if (watch === undefined) return;
    if (!showsEmbeds(after)) return;

    watch.attempts += 1;
    if (watch.attempts >= MAX_ATTEMPTS) this.watched.delete(after.id);
    try {
      await after.suppressEmbeds(true);
      // Info, not debug: production logs drop debug, and this is the only
      // trace that a late embed was caught.
      this.deps.logger.info(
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
