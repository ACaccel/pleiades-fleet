import type { Message } from 'discord.js';
import type { GuildSettings, GuildSettingsRuntime } from '../../../core/guild-settings';
import { logError } from '../../../core/logger';
import type { PermissionRankPolicy, PluginEventContext } from '../../../core/plugin';
import type { GalleryReaderService } from '../../../application/gallery-reader/service';
import type { ReplyRecorder } from '../../../application/reply-withdrawal/reply-withdrawal';
import type { UsageRecorder } from '../../../application/usage';
import { ancestorChannelIdsOf } from '../../../infra/discord';
import type { HostStats, LinkPreviewProviderRegistry } from '../../../infra/link-preview';
import type { SocialLinkPreviewPluginConfig } from '../config';
import type { LateEmbedGuard } from './late-embed-guard';
import { runSocialLinkPreview } from './orchestrator';
import type { VideoRetryQueue } from './video-retry';

type SocialPreviewPreferences = GuildSettings['socialPreview'];

/** What the `messageCreate` handler reads, as the plugin holds it once `init` ran. */
export interface SocialPreviewMessageDeps {
  readonly config: SocialLinkPreviewPluginConfig;
  readonly allowedBotIds: ReadonlySet<string>;
  /** Absent when the feature is disabled. */
  readonly registry: LinkPreviewProviderRegistry | undefined;
  readonly settings?: GuildSettingsRuntime;
  /** Resolved lazily: it throws for an event dispatched before `init`. */
  readonly policy: () => PermissionRankPolicy;
  readonly galleryReader?: GalleryReaderService;
  readonly withdrawal?: ReplyRecorder;
  readonly lateEmbeds?: LateEmbedGuard;
  /** Counts each posted preview as a use by the author. */
  readonly usage?: UsageRecorder;
  /** Collects what every embed proxy answered, for the hourly report. */
  readonly hostStats?: HostStats;
  /** Asks again for a video a preview was posted without. */
  readonly videoRetry?: Pick<VideoRetryQueue, 'schedule'>;
}

/**
 * Whether a message may get a preview: the feature is on, the author is a person
 * or an allow-listed bot other than this one, and the guild channel is enabled,
 * unsuppressed by rank and sendable. Resolves to the guild's preview preferences
 * (`undefined` without per-guild settings), or `false` when it may not.
 */
const previewAdmission = (
  deps: SocialPreviewMessageDeps,
  message: Message,
): { preferences: SocialPreviewPreferences | undefined } | false => {
  // Disabled configs carry no proxy hosts and therefore no registry;
  // both halves are checked because nothing ties them together at
  // this point beyond how the factory built them.
  if (!deps.config.enabled || deps.registry === undefined) return false;
  // Never preview our own output, even if this bot is accidentally allow-listed.
  if (message.author.id === message.client.user.id) return false;
  if (message.author.bot && !deps.allowedBotIds.has(message.author.id)) return false;
  if (message.guildId === null) return false; // guild-only
  const ancestors = ancestorChannelIdsOf(message.channel, message.guild?.channels.cache);
  const snapshot = deps.settings?.get(message.guildId);
  if (
    deps.settings !== undefined &&
    (snapshot === undefined ||
      !deps.settings.isEnabled(message.guildId, 'social_preview', message.channelId, ancestors))
  )
    return false;
  // Channels above the social_preview rank ceiling are suppressed.
  // Default ceiling is unbounded, so this is a no-op unless an operator
  // sets a finite `social_preview.maxChannelRank`.
  if (deps.policy().isSuppressed(message.guildId, 'social_preview', message.channelId, ancestors))
    return false;
  if (!message.channel.isSendable()) return false;
  return { preferences: snapshot?.settings.socialPreview };
};

/**
 * The preview options for a guild: its preferences narrow the operator config
 * (strategy, a lower URL cap, the providers the config allows, video on or off).
 */
export const previewOptions = (
  config: SocialLinkPreviewPluginConfig,
  preferences: SocialPreviewPreferences | undefined,
): Pick<Parameters<typeof runSocialLinkPreview>[0], 'config' | 'providers' | 'videoEnabled'> =>
  preferences === undefined
    ? { config }
    : {
        config: {
          ...config,
          originalMessageStrategy: preferences.originalMessageStrategy,
          maxUrlsPerMessage: Math.min(config.maxUrlsPerMessage, preferences.maxUrlsPerMessage),
        },
        providers: new Set(
          preferences.providers.filter(
            (name) =>
              config.providers === undefined ||
              config.providers.some((allowed) => allowed === name),
          ),
        ),
        videoEnabled: preferences.videoEnabled,
      };

/** Counts a posted preview; an allow-listed bot author is not a member. */
const postedCounter =
  (usage: UsageRecorder, guildId: string, message: Message) =>
  (feature: `preview:${string}` | 'gallery:open'): void =>
    usage.record(guildId, feature, message.author.bot ? undefined : message.author.id);

/**
 * Hands a video-less preview to the retry queue. Each attempt runs minutes
 * later, so it reads the guild's settings again: the feature, the channel or
 * the provider may have been switched off since the preview was posted.
 */
const videoRetryScheduler =
  (
    deps: SocialPreviewMessageDeps,
    queue: Pick<VideoRetryQueue, 'schedule'>,
    logger: PluginEventContext['logger'],
    message: Message,
  ): NonNullable<Parameters<typeof runSocialLinkPreview>[0]['scheduleVideoRetry']> =>
  ({ reply, provider, url }) =>
    queue.schedule({
      reply,
      provider,
      url,
      stillWanted: () => {
        const admission = previewAdmission(deps, message);
        if (admission === false) return false;
        const { providers } = previewOptions(deps.config, admission.preferences);
        return providers === undefined || providers.has(provider.name);
      },
      logger: logger.child({
        guildId: message.guildId,
        channelId: message.channelId,
        messageId: message.id,
      }),
    });

/**
 * Previews the social links of a new message. Every error is logged and
 * swallowed so a bad link cannot break the channel.
 */
export const handleSocialPreviewMessage = async (
  deps: SocialPreviewMessageDeps,
  ctx: Pick<PluginEventContext, 'translator' | 'logger'>,
  message: Message,
): Promise<void> => {
  const admission = previewAdmission(deps, message);
  if (admission === false || deps.registry === undefined) return;
  try {
    await runSocialLinkPreview(
      {
        registry: deps.registry,
        ...previewOptions(deps.config, admission.preferences),
        translator: ctx.translator,
        logger: ctx.logger,
        ...(deps.galleryReader === undefined ? {} : { galleryReader: deps.galleryReader }),
        ...(deps.withdrawal === undefined ? {} : { withdrawal: deps.withdrawal }),
        ...(deps.lateEmbeds === undefined ? {} : { lateEmbeds: deps.lateEmbeds }),
        ...(deps.hostStats === undefined ? {} : { hostStats: deps.hostStats }),
        ...(deps.videoRetry === undefined
          ? {}
          : {
              scheduleVideoRetry: videoRetryScheduler(deps, deps.videoRetry, ctx.logger, message),
            }),
        ...(deps.usage === undefined || message.guildId === null
          ? {}
          : { onPosted: postedCounter(deps.usage, message.guildId, message) }),
      },
      message,
    );
  } catch (err: unknown) {
    // Inner code already swallows per-URL failures; this is the
    // belt-and-suspenders guard for anything unexpected.
    logError(ctx.logger, message.guildId, err);
  }
};
