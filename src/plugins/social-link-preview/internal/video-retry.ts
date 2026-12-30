/**
 * Asks again for the video of a preview that was posted without it.
 *
 * Embed proxies lose a post's video intermittently: the same proxy that
 * answers a reel with only its poster frame may serve the video minutes
 * later. A provider flags such a preview `videoExpected`; the preview is
 * posted at once and the link is probed again after each of
 * {@link RETRY_DELAYS_MS}. The first attempt that finds the video edits the
 * reply to that proxy URL, which Discord unfurls into a playable embed.
 * When every attempt fails the reply stays as posted.
 *
 * Attempts are timers in memory: a restart drops them, which leaves the
 * image preview in place. Each attempt re-checks that previews are still
 * wanted for the message, and at most {@link MAX_PENDING} previews wait at a
 * time; further ones keep their image preview.
 */
import type { Message } from 'discord.js';

import { logError, type Logger } from '../../../core/logger';
import { isUnknownMessageError } from '../../../infra/discord/unknown-resource';
import type { HostStats, LinkPreviewProvider } from '../../../infra/link-preview';

/** Waits before the first, second and third attempt; the list length caps the attempts. */
const RETRY_DELAYS_MS: readonly number[] = [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
const MAX_PENDING = 100;

const LOG_VIDEO_FOUND = 'social-link-preview: video found on a later attempt; preview updated';

/** One posted preview waiting for its video. */
export interface VideoRetryJob {
  /** The bot's reply that holds the video-less proxy link. */
  readonly reply: Pick<Message, 'id' | 'edit'>;
  readonly provider: LinkPreviewProvider;
  /** The source link the preview was built from. */
  readonly url: URL;
  /** Whether previews are still wanted for the original message; read at each attempt. */
  readonly stillWanted: () => boolean;
  /** Logger bound to the original message. */
  readonly logger: Logger;
}

interface VideoRetryDeps {
  /** Per-host probe timeout, as for the first probe. */
  readonly timeoutMs: number;
  readonly hostStats?: HostStats;
  /** Test seam; defaults to {@link RETRY_DELAYS_MS}. */
  readonly delaysMs?: readonly number[];
}

export class VideoRetryQueue {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly delaysMs: readonly number[];

  public constructor(private readonly deps: VideoRetryDeps) {
    this.delaysMs = deps.delaysMs ?? RETRY_DELAYS_MS;
  }

  /** Start the attempts for a preview that was just posted without its video. */
  public schedule(job: VideoRetryJob): void {
    if (this.timers.size >= MAX_PENDING) return;
    this.arm(job, 0);
  }

  /** Drop every pending attempt. */
  public stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private arm(job: VideoRetryJob, index: number): void {
    const delayMs = this.delaysMs[index];
    if (delayMs === undefined) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.attempt(job, index);
    }, delayMs);
    // A pending attempt must never hold the process open.
    timer.unref();
    this.timers.add(timer);
  }

  private async attempt(job: VideoRetryJob, index: number): Promise<void> {
    try {
      if (!job.stillWanted()) return;
      const result = await job.provider.build(job.url, {
        timeoutMs: this.deps.timeoutMs,
        logger: job.logger,
        retry: index + 1,
        ...(this.deps.hostStats === undefined ? {} : { hostStats: this.deps.hostStats }),
      });
      const preview = result.ok ? result.value : null;
      if (preview?.kind === 'rewritten-url' && preview.videoExpected !== true) {
        await job.reply.edit({ content: preview.url, allowedMentions: { parse: [] } });
        // Info, not debug: production logs drop debug, and this is the only
        // trace that an attempt paid off.
        job.logger.info(
          { provider: job.provider.name, url: job.url.href, attempt: index + 1 },
          LOG_VIDEO_FOUND,
        );
        return;
      }
      this.arm(job, index + 1);
    } catch (err: unknown) {
      // The reply was deleted, usually with its original: nothing is left to update.
      if (!isUnknownMessageError(err)) logError(job.logger, null, err);
    }
  }
}
