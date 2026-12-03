/**
 * The automatic features `/help` explains: behaviour members trigger by
 * chatting rather than by a command. Each composition root declares the
 * ones it runs (`BaseBot.helpFeatures`); {@link resolveHelpFeatures} keeps
 * those this server has turned on and, for server managers, also those the
 * deployment offers but the server has turned off.
 */
import type {
  GuildFeature,
  GuildSettingsSnapshot,
  OperatorCapabilities,
} from '../../../core/guild-settings';
import {
  autoReply,
  earthquake,
  galleryReader,
  scopedFor,
  socialPreview,
  type Resolved,
} from './help-feature-rules';

/** Render order of the automatic features. */
export const HELP_FEATURES = [
  'social_preview',
  'gallery_reader',
  'auto_reply',
  'earthquake',
  'llm_chat',
  'llm_auto_reply',
] as const;

export type HelpFeature = (typeof HELP_FEATURES)[number];

/** Translator keys and parameters of one line a feature's page lists. */
export interface HelpFact {
  readonly key: string;
  readonly params?: Readonly<Record<string, string | number>>;
  /** Provider names the line lists, translated by the page. */
  readonly providers?: readonly string[];
}

export interface HelpFeatureEntry {
  readonly feature: HelpFeature;
  /** False only for managers, who also see what the server could turn on. */
  readonly enabled: boolean;
  /** The server limits the feature to some channels. */
  readonly scoped: boolean;
  readonly facts: readonly HelpFact[];
}

/** The slice of the guild settings service the resolution reads. */
interface HelpFeatureSettings {
  readonly capabilities: OperatorCapabilities;
  get(guildId: string): GuildSettingsSnapshot | undefined;
}

export interface HelpFeatureSource {
  readonly declared: readonly HelpFeature[];
  readonly settings: HelpFeatureSettings | undefined;
  /** `null` in DMs, where server features are not shown. */
  readonly guildId: string | null;
  /** The deployment runs the gallery reader. */
  readonly galleryReader: boolean;
  /** Server managers also see features the server has turned off. */
  readonly canManage: boolean;
}

/** The settings switch whose channel scope a feature follows. */
const SCOPE_OF: Partial<Record<HelpFeature, GuildFeature>> = {
  social_preview: 'social_preview',
  gallery_reader: 'social_preview',
  auto_reply: 'auto_reply',
};

const resolveOne = (
  feature: HelpFeature,
  source: HelpFeatureSource,
  snapshot: GuildSettingsSnapshot | undefined,
): Resolved => {
  if (feature === 'llm_chat' || feature === 'llm_auto_reply') return { enabled: true, facts: [] };
  const capabilities = source.settings?.capabilities;
  if (snapshot === undefined || capabilities === undefined) return undefined;
  const { settings } = snapshot;
  if (feature === 'earthquake') return earthquake(settings, capabilities);
  if (!capabilities.features[SCOPE_OF[feature] ?? 'social_preview']) return undefined;
  if (feature === 'auto_reply') return autoReply(settings);
  if (feature === 'social_preview') return socialPreview(settings, capabilities.socialProviders);
  return source.galleryReader ? galleryReader(settings, capabilities.socialProviders) : undefined;
};

/** The declared features this viewer should read about, in render order. */
export const resolveHelpFeatures = (source: HelpFeatureSource): HelpFeatureEntry[] => {
  const snapshot = source.guildId === null ? undefined : source.settings?.get(source.guildId);
  return HELP_FEATURES.filter((feature) => source.declared.includes(feature)).flatMap((feature) => {
    const resolved = resolveOne(feature, source, snapshot);
    if (resolved === undefined || (!resolved.enabled && !source.canManage)) return [];
    const scope = SCOPE_OF[feature];
    const scoped =
      resolved.enabled && scope !== undefined && snapshot !== undefined
        ? scopedFor(snapshot.settings, scope)
        : false;
    return [{ feature, scoped, ...resolved }];
  });
};
