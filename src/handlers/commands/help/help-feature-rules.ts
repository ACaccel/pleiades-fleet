/**
 * How each server-governed automatic feature reads in `/help`: whether the
 * deployment offers it (`undefined` when not), whether this server has it
 * on, and the facts its page lists. Only what the server turned on and the
 * deployment allows counts, mirroring the plugins' own checks.
 */
import type {
  GuildFeature,
  GuildSettings,
  OperatorCapabilities,
} from '../../../core/guild-settings';
import { isGallerySourceName } from '../../../infra/link-preview';
import type { HelpFeatureEntry } from './help-features';

export type Resolved = Omit<HelpFeatureEntry, 'feature' | 'scoped'> | undefined;

const switchedOn = (settings: GuildSettings, feature: GuildFeature): boolean =>
  settings.features[feature].enabled;

export const scopedFor = (settings: GuildSettings, feature: GuildFeature): boolean => {
  const scope = settings.features[feature];
  return scope.mode === 'allowlist' || scope.excludedChannelIds.length > 0;
};

export const socialPreview = (settings: GuildSettings, offered: readonly string[]): Resolved => {
  const offeredLinks = offered.filter((name) => !isGallerySourceName(name));
  if (offeredLinks.length === 0) return undefined;
  const preview = settings.socialPreview;
  const providers = preview.providers.filter((name) => offeredLinks.includes(name));
  const enabled = switchedOn(settings, 'social_preview') && providers.length > 0;
  return {
    enabled,
    facts: enabled
      ? [
          { key: 'replies:help.fact.providers', providers },
          { key: `replies:help.fact.original_${preview.originalMessageStrategy}` },
          { key: 'replies:help.fact.max_urls', params: { count: preview.maxUrlsPerMessage } },
          ...(preview.videoEnabled ? [] : [{ key: 'replies:help.fact.video_off' }]),
        ]
      : [],
  };
};

export const galleryReader = (settings: GuildSettings, offered: readonly string[]): Resolved => {
  if (!offered.some(isGallerySourceName)) return undefined;
  const sources = settings.socialPreview.providers.filter(
    (name) => isGallerySourceName(name) && offered.includes(name),
  );
  const enabled = switchedOn(settings, 'social_preview') && sources.length > 0;
  return {
    enabled,
    facts: enabled ? [{ key: 'replies:help.fact.sources', providers: sources }] : [],
  };
};

export const autoReply = (settings: GuildSettings): Resolved => {
  const { keywords, random, dice } = settings.autoReply;
  const parts = [keywords && 'keywords', random && 'random', dice && 'dice'].filter(
    (part): part is string => part !== false,
  );
  const enabled = switchedOn(settings, 'auto_reply') && parts.length > 0;
  return {
    enabled,
    facts: enabled ? parts.map((part) => ({ key: `replies:help.fact.auto_reply_${part}` })) : [],
  };
};

export const earthquake = (
  settings: GuildSettings,
  capabilities: OperatorCapabilities,
): Resolved => {
  const offered = capabilities.earthquake;
  if (offered === undefined || (!offered.alerts && !offered.reports)) return undefined;
  const { alertsEnabled, reportsEnabled, channelId, roleId } = settings.earthquake;
  const alerts = offered.alerts && alertsEnabled;
  const reports = offered.reports && reportsEnabled;
  const enabled = channelId !== null && (alerts || reports);
  if (!enabled) return { enabled, facts: [] };
  return {
    enabled,
    facts: [
      { key: 'replies:help.fact.earthquake_channel', params: { channel: `<#${channelId}>` } },
      ...(alerts
        ? [
            roleId === null
              ? { key: 'replies:help.fact.earthquake_alerts' }
              : {
                  key: 'replies:help.fact.earthquake_alerts_role',
                  params: { role: `<@&${roleId}>` },
                },
          ]
        : []),
      ...(reports ? [{ key: 'replies:help.fact.earthquake_reports' }] : []),
    ],
  };
};
