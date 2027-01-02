/**
 * Orchestrates social-link-preview handling for one message once the
 * plugin's cheap guards have passed.
 *
 * Sequence: extract candidate URLs -> for each, find a provider ->
 * build the preview -> render the reply -> apply the original-message
 * strategy. Bounded by `maxUrlsPerMessage` previews. Every failure mode
 * is silent to the channel: a provider `Err` is logged and skipped, a
 * `null` result (matched but not previewable) is skipped cleanly (the
 * provider logs the reason against the message), a
 * message withdrawn while its preview was being built ends the pass at
 * debug level, and suppression failures are swallowed inside
 * {@link applyOriginalMessageStrategy}.
 *
 * A proxy link posted without the video its link promises is handed to
 * `scheduleVideoRetry`, which probes again later (see `video-retry.ts`).
 *
 * A post its source marks as sensitive is posted behind a spoiler, except in
 * an age-restricted channel. Unmarked posts are shown as they are.
 *
 * Gallery links (nhentai, wnacg, E-Hentai) are skipped outside age-restricted
 * channels before any request is made, and otherwise become a paged reader
 * message posted through the shared {@link GalleryReaderService}.
 *
 * Every reply is recorded with {@link PreviewWithdrawal}, so deleting the
 * original also deletes its preview, except under the `delete` strategy:
 * there the bot removes the original itself and the preview replaces it.
 */
import type { Message } from 'discord.js';

import type { GalleryReaderService } from '../../../application/gallery-reader/service';
import type { ReplyRecorder } from '../../../application/reply-withdrawal/reply-withdrawal';
import { buildGalleryMessage } from '../../../application/gallery-reader/view';
import { logError, type Logger } from '../../../core/logger';
import { bindTranslator, type Translator } from '../../../core/i18n';
import { isAgeRestrictedChannel } from '../../../infra/discord';
import { isUnknownMessageReferenceError } from '../../../infra/discord/unknown-message-reference';
import {
  isGallerySourceName,
  type HostStats,
  type LinkPreviewProvider,
  type LinkPreviewProviderRegistry,
  type LinkPreviewResult,
} from '../../../infra/link-preview';
import type { SocialLinkPreviewPluginConfig } from '../config';
import { extractUrls } from './extract-urls';
import { renderPreview } from './render';
import { applyOriginalMessageStrategy } from './suppress';
import type { LateEmbedGuard } from './late-embed-guard';

/** Operator-facing debug line for the withdrawn-message race (no scattered literals). */
const LOG_MESSAGE_WITHDRAWN =
  'social-link-preview: original message deleted before its preview was posted; skipped';
const LOG_GALLERY_UNAVAILABLE = 'social-link-preview: gallery page unavailable; skipped';

type GalleryReader = Pick<GalleryReaderService, 'remember' | 'loadPage'>;

/** Collaborators for {@link runSocialLinkPreview}; all injectable for tests. */
interface RunSocialLinkPreviewDeps {
  readonly registry: LinkPreviewProviderRegistry;
  readonly config: Pick<
    SocialLinkPreviewPluginConfig,
    | 'originalMessageStrategy'
    | 'timeoutMs'
    | 'maxUrlsPerMessage'
    | 'maxVideoBytes'
    | 'videoTimeoutMs'
  >;
  readonly translator: Translator;
  readonly logger: Logger;
  readonly providers?: ReadonlySet<string>;
  readonly videoEnabled?: boolean;
  /** Absent when gallery previews are off; gallery links are then ignored. */
  readonly galleryReader?: GalleryReader;
  /** Absent in callers that never withdraw previews. */
  readonly withdrawal?: ReplyRecorder;
  /** Absent in callers that never re-suppress late auto-embeds. */
  readonly lateEmbeds?: Pick<LateEmbedGuard, 'watch' | 'forget'>;
  /** Absent in callers that do not report proxy health. */
  readonly hostStats?: HostStats;
  /** Receives a proxy link posted without its expected video; absent, it is never retried. */
  readonly scheduleVideoRetry?: (job: {
    readonly reply: Message;
    readonly provider: LinkPreviewProvider;
    readonly url: URL;
  }) => void;
  /** Called once per preview posted: `preview:<provider>` or `gallery:open`. */
  readonly onPosted?: (feature: `preview:${string}` | 'gallery:open') => void;
}

type ReplyObserver = ((reply: Message) => void) | undefined;

/** Post a gallery's reader message; `false` when its page could not be loaded. */
const postGallery = async (
  message: Message,
  preview: Extract<LinkPreviewResult, { readonly kind: 'gallery' }>,
  reader: GalleryReader,
  deps: Pick<RunSocialLinkPreviewDeps, 'translator' | 'logger'>,
  onReply: ReplyObserver,
): Promise<boolean> => {
  const { gallery } = preview;
  reader.remember(gallery);
  const outcome = await reader.loadPage(gallery.source, gallery.id, preview.startPage);
  if (outcome.status !== 'ok') {
    deps.logger.debug(
      { guildId: message.guildId, source: gallery.source, galleryId: gallery.id, outcome },
      LOG_GALLERY_UNAVAILABLE,
    );
    return false;
  }
  const reply = await message.reply(
    buildGalleryMessage(
      outcome.gallery,
      outcome.page,
      outcome.media,
      bindTranslator(deps.translator),
    ),
  );
  onReply?.(reply);
  return true;
};

export const runSocialLinkPreview = async (
  deps: RunSocialLinkPreviewDeps,
  message: Message,
): Promise<void> => {
  const urls = extractUrls(message.content);
  if (urls.length === 0) return;

  const { withdrawal } = deps;
  const onReply: ReplyObserver =
    withdrawal === undefined || deps.config.originalMessageStrategy === 'delete'
      ? undefined
      : (reply) => withdrawal.recordReply(message, reply);

  let previewed = 0;
  for (const url of urls) {
    if (previewed >= deps.config.maxUrlsPerMessage) break;

    const provider = deps.registry.findProvider(url);
    if (provider === undefined) continue;
    if (deps.providers !== undefined && !deps.providers.has(provider.name)) continue;
    if (
      isGallerySourceName(provider.name) &&
      (deps.galleryReader === undefined || !isAgeRestrictedChannel(message.channel))
    ) {
      continue;
    }

    const result = await provider.build(url, {
      timeoutMs: deps.config.timeoutMs,
      // A provider logs why it skipped a link; the message is what an
      // operator looks the skip up by.
      logger: deps.logger.child({
        guildId: message.guildId,
        channelId: message.channelId,
        messageId: message.id,
      }),
      ...(deps.hostStats === undefined ? {} : { hostStats: deps.hostStats }),
    });
    if (!result.ok) {
      logError(deps.logger, message.guildId, result.error);
      continue;
    }
    if (result.value === null) continue; // matched host but not previewable

    const preview = result.value;
    try {
      if (preview.kind === 'gallery') {
        if (deps.galleryReader === undefined) continue;
        if (!(await postGallery(message, preview, deps.galleryReader, deps, onReply))) continue;
      } else {
        let posted: Message | undefined;
        await renderPreview(message, preview, deps.translator, {
          maxVideoBytes: deps.config.maxVideoBytes,
          videoTimeoutMs: deps.config.videoTimeoutMs,
          videoEnabled: deps.videoEnabled,
          spoiler:
            preview.kind === 'rewritten-url' &&
            preview.sensitive === true &&
            !isAgeRestrictedChannel(message.channel),
          logger: deps.logger,
          onReply: (reply) => {
            posted ??= reply;
            onReply?.(reply);
          },
        });
        if (
          posted !== undefined &&
          preview.kind === 'rewritten-url' &&
          preview.videoExpected === true
        ) {
          deps.scheduleVideoRetry?.({ reply: posted, provider, url });
        }
      }
      deps.onPosted?.(preview.kind === 'gallery' ? 'gallery:open' : `preview:${provider.name}`);
      await applyOriginalMessageStrategy(
        message,
        deps.config.originalMessageStrategy,
        deps.logger,
        deps.lateEmbeds,
      );
      previewed += 1;
    } catch (err: unknown) {
      // The author (or a moderator) removed the message while the probe
      // was running. Nothing is left to reply to and every remaining URL
      // would fail the same way, so end the pass; this is routine, not a
      // fault, so it is logged at debug rather than error.
      if (isUnknownMessageReferenceError(err)) {
        deps.logger.debug(
          { guildId: message.guildId, channelId: message.channelId, messageId: message.id },
          LOG_MESSAGE_WITHDRAWN,
        );
        return;
      }
      // A transient reply/API failure on one URL must not abort previews
      // for the message's remaining URLs.
      logError(deps.logger, message.guildId, err);
    }
  }
};
