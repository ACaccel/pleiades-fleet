import { z } from 'zod';

export const GUILD_SETTINGS_SCHEMA_VERSION = 10;

/**
 * Older stored versions the repository upgrades on read. Version 2 added
 * defaulted sections; version 3 opens gallery previews; version 4 adds
 * opt-in earthquake destinations and removes targeted-user replies;
 * version 5 adds the moderation vote threshold mode; version 6 adds thread
 * votes, enabled for every stored server; version 7 adds the thread vote ban
 * duration; version 8 adds announcements, enabled for every stored server;
 * version 9 adds empty thread claim reviewer lists; version 10 opens the
 * E-Hentai gallery reader.
 */
export const UPGRADABLE_GUILD_SETTINGS_VERSIONS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** How a vote's pass threshold is chosen when the vote starts. */
export const VOTE_THRESHOLD_MODES = ['fixed', 'dynamic'] as const;
export type VoteThresholdMode = (typeof VOTE_THRESHOLD_MODES)[number];

/** Moderation vote fields version 5 adds; earlier records keep the fixed threshold. */
const MODERATION_VOTE_V5_DEFAULTS = { thresholdMode: 'fixed', activeRatioPercent: 30 } as const;

/** Thread vote fields version 7 adds; a passing thread vote bans for this many hours. */
const THREAD_VOTE_V7_DEFAULTS = { banDurationHours: 24 } as const;

/** Announcement preferences version 8 adds; only managers and bot admins publish by default. */
const ANNOUNCEMENTS_V8_DEFAULTS = { publisherRoleIds: [] as string[] };

/** Thread management preferences version 9 adds; no reviewer means claims are refused. */
const THREAD_MANAGEMENT_V9_DEFAULTS = {
  claimReviewerUserIds: [] as string[],
  claimReviewerRoleIds: [] as string[],
};

/**
 * Preview providers version 3 adds to every stored server once, so the
 * nhentai and wnacg readers start enabled everywhere; a manager who removes
 * them afterwards keeps them removed. Deployment capabilities still apply.
 */
const PROVIDERS_OPENED_IN_V3 = ['nhentai', 'wnacg'] as const;

/** The E-Hentai reader, opened once for every stored server like {@link PROVIDERS_OPENED_IN_V3}. */
const PROVIDERS_OPENED_IN_V10 = ['ehentai'] as const;

export const FEATURES = [
  'auto_reply',
  'social_preview',
  'guild_events',
  'channel_logging',
  'activities',
  'giveaways',
  'temp_roles',
  'thread_management',
  'thread_vote',
  'reports',
  'entertainment',
  'moderation_vote',
  'role_panels',
  'talk',
  'roll_call',
  'announcements',
] as const;
export type GuildFeature = (typeof FEATURES)[number];
export const CATEGORIES = [
  'auto_reply',
  'social_preview',
  'activities',
  'giveaways',
  'temp_roles',
  'entertainment',
  'reports',
] as const;
export type GuildSettingsCategory = (typeof CATEGORIES)[number];
export const ENTERTAINMENT_COMMANDS = [
  'gay',
  'give_score',
  'menu_author_avatar',
  'menu_get_avatar',
  'menu_get_sticker',
  'menu_give_score',
] as const;
export type EntertainmentCommand = (typeof ENTERTAINMENT_COMMANDS)[number];
const isTimeZone = (value: string): boolean => {
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
};
const generalSettingsSchema = z
  .object({
    language: z.enum(['inherit', 'en', 'zh-TW']),
    timeZone: z.string().min(1).max(100).refine(isTimeZone).nullable(),
  })
  .strict()
  .prefault({ language: 'inherit', timeZone: null });
const entertainmentCommandSchema = z
  .object({
    enabled: z.boolean(),
    cooldownSeconds: z.number().int().min(0).max(86400),
  })
  .strict()
  .prefault({ enabled: true, cooldownSeconds: 0 });
const entertainmentShape = Object.fromEntries(
  ENTERTAINMENT_COMMANDS.map((command) => [command, entertainmentCommandSchema]),
) as Record<EntertainmentCommand, typeof entertainmentCommandSchema>;
const entertainmentSettingsSchema = z.object(entertainmentShape).strict().prefault({});

const snowflake = z.string().regex(/^\d{17,20}$/);
const ids = z
  .array(snowflake)
  .max(25)
  .refine((values) => new Set(values).size === values.length);
export const featureSettingsSchema = z
  .object({
    enabled: z.boolean(),
    mode: z.enum(['all', 'allowlist']),
    channelIds: ids,
    excludedChannelIds: ids,
  })
  .strict();
const featureShape = Object.fromEntries(
  FEATURES.map((feature) => [feature, featureSettingsSchema]),
) as Record<GuildFeature, typeof featureSettingsSchema>;
const guildSettingsAccessDraftSchema = z
  .object({
    mode: z.enum(['managers', 'roles', 'everyone']),
    roleIds: ids,
    categories: z
      .array(z.enum(CATEGORIES))
      .max(CATEGORIES.length)
      .refine((values) => new Set(values).size === values.length),
  })
  .strict();
const guildSettingsAccessSchema = guildSettingsAccessDraftSchema.refine(
  (access) => access.mode !== 'roles' || access.roleIds.length > 0,
);
export const guildSettingsDraftSchema = z
  .object({
    general: generalSettingsSchema,
    earthquake: z
      .object({
        alertsEnabled: z.boolean(),
        reportsEnabled: z.boolean(),
        channelId: snowflake.nullable(),
        roleId: snowflake.nullable(),
      })
      .strict()
      .prefault({ alertsEnabled: false, reportsEnabled: false, channelId: null, roleId: null }),
    entertainment: entertainmentSettingsSchema,
    moderationVote: z
      .object({
        thresholdMode: z.enum(VOTE_THRESHOLD_MODES),
        threshold: z.number().int().min(2).max(50),
        activeRatioPercent: z.number().int().min(1).max(100),
        voteWindowSeconds: z.number().int().min(10).max(600),
        durationMinutes: z.number().int().min(1).max(5),
        voterRoleIds: ids,
      })
      .strict()
      .prefault({
        ...MODERATION_VOTE_V5_DEFAULTS,
        threshold: 5,
        voteWindowSeconds: 60,
        durationMinutes: 1,
        voterRoleIds: [],
      }),
    threadVote: z
      .object({
        thresholdMode: z.enum(VOTE_THRESHOLD_MODES),
        threshold: z.number().int().min(2).max(50),
        activeRatioPercent: z.number().int().min(1).max(100),
        voteWindowMinutes: z.number().int().min(1).max(1440),
        /** How long a passing vote bans the target; at most one week. */
        banDurationHours: z.number().int().min(1).max(168),
        voterRoleIds: ids,
      })
      .strict()
      .prefault({
        thresholdMode: 'dynamic',
        threshold: 5,
        activeRatioPercent: 30,
        voteWindowMinutes: 10,
        ...THREAD_VOTE_V7_DEFAULTS,
        voterRoleIds: [],
      }),
    announcements: z
      .object({
        /** Roles whose members may publish and manage `/announce` posts. */
        publisherRoleIds: ids,
      })
      .strict()
      .prefault({ publisherRoleIds: [] }),
    threadManagement: z
      .object({
        /** Members who receive and may decide `/thread claim` requests. */
        claimReviewerUserIds: ids,
        /** Roles whose current members receive and may decide `/thread claim` requests. */
        claimReviewerRoleIds: ids,
      })
      .strict()
      .prefault({ claimReviewerUserIds: [], claimReviewerRoleIds: [] }),
    features: z.object(featureShape).strict(),
    access: guildSettingsAccessDraftSchema,
    channels: z
      .object({
        debug: snowflake.nullable(),
        event: snowflake.nullable(),
        giveaway: snowflake.nullable(),
      })
      .strict(),
    autoReply: z
      .object({
        keywords: z.boolean(),
        random: z.boolean(),
        dice: z.boolean(),
        reactions: z.boolean(),
        probability: z.number().finite().min(0).max(1),
        cooldownSeconds: z.number().int().min(0).max(86400),
      })
      .strict(),
    socialPreview: z
      .object({
        providers: z
          .array(z.string().min(1).max(64))
          .max(25)
          .refine((values) => new Set(values).size === values.length),
        originalMessageStrategy: z.enum(['suppress', 'leave', 'delete']),
        maxUrlsPerMessage: z.number().int().min(1).max(5),
        videoEnabled: z.boolean(),
      })
      .strict(),
  })
  .strict();
export const guildSettingsSchema = guildSettingsDraftSchema.extend({
  access: guildSettingsAccessSchema,
});
export type GuildSettings = z.infer<typeof guildSettingsSchema>;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Entertainment preferences of commands that no longer exist; stored records may still carry them. */
const RETIRED_ENTERTAINMENT_COMMANDS: readonly string[] = ['random_restaurant'];

export const normalizeGuildSettings = (value: unknown): GuildSettings => {
  if (!isRecord(value)) return guildSettingsSchema.parse(value);
  // Versions 1–3 stored the retired `autoReply.lucky` preference; retain strict
  // validation for every other unknown key.
  let stored = value;
  if (isRecord(stored.autoReply)) {
    const { lucky: _lucky, ...autoReply } = stored.autoReply;
    stored = { ...stored, autoReply };
  }
  if (isRecord(stored.entertainment)) {
    stored = {
      ...stored,
      entertainment: Object.fromEntries(
        Object.entries(stored.entertainment).filter(
          ([command]) => !RETIRED_ENTERTAINMENT_COMMANDS.includes(command),
        ),
      ),
    };
  }
  return guildSettingsSchema.parse(stored);
};

/** Add the fields version 5 introduced without overwriting stored choices. */
const addVersion5Fields = (value: unknown): unknown => {
  if (!isRecord(value) || !isRecord(value.moderationVote)) return value;
  return {
    ...value,
    moderationVote: { ...MODERATION_VOTE_V5_DEFAULTS, ...value.moderationVote },
  };
};

/** Version 6 opens thread votes everywhere; deployment capabilities still apply. */
const addVersion6Fields = (value: unknown): unknown => {
  if (!isRecord(value) || !isRecord(value.features) || 'thread_vote' in value.features)
    return value;
  return {
    ...value,
    features: {
      ...value.features,
      thread_vote: { enabled: true, mode: 'all', channelIds: [], excludedChannelIds: [] },
    },
  };
};

/** Add the fields version 7 introduced without overwriting stored choices. */
const addVersion7Fields = (value: unknown): unknown => {
  if (!isRecord(value) || !isRecord(value.threadVote)) return value;
  return { ...value, threadVote: { ...THREAD_VOTE_V7_DEFAULTS, ...value.threadVote } };
};

/** Version 8 opens announcements everywhere and adds an empty publisher role list. */
const addVersion8Fields = (value: unknown): unknown => {
  if (!isRecord(value)) return value;
  const features =
    isRecord(value.features) && !('announcements' in value.features)
      ? {
          ...value.features,
          announcements: { enabled: true, mode: 'all', channelIds: [], excludedChannelIds: [] },
        }
      : value.features;
  const announcements = isRecord(value.announcements)
    ? { ...ANNOUNCEMENTS_V8_DEFAULTS, ...value.announcements }
    : { ...ANNOUNCEMENTS_V8_DEFAULTS };
  return { ...value, features, announcements };
};

/** Version 9 adds empty claim reviewer lists; other values stay as stored. */
const addVersion9Fields = (value: unknown): unknown => {
  if (!isRecord(value)) return value;
  const threadManagement = isRecord(value.threadManagement)
    ? { ...THREAD_MANAGEMENT_V9_DEFAULTS, ...value.threadManagement }
    : { ...THREAD_MANAGEMENT_V9_DEFAULTS };
  return { ...value, threadManagement };
};

/** Bring settings stored under `fromVersion` to the current schema version. */
export const upgradeGuildSettings = (fromVersion: number, value: unknown): GuildSettings => {
  const v5 = fromVersion < 5 ? addVersion5Fields(value) : value;
  const v6 = fromVersion < 6 ? addVersion6Fields(v5) : v5;
  const v7 = fromVersion < 7 ? addVersion7Fields(v6) : v6;
  const v8 = fromVersion < 8 ? addVersion8Fields(v7) : v7;
  const settings = normalizeGuildSettings(fromVersion < 9 ? addVersion9Fields(v8) : v8);
  const opened: readonly string[] = [
    ...(fromVersion < 3 ? PROVIDERS_OPENED_IN_V3 : []),
    ...(fromVersion < 10 ? PROVIDERS_OPENED_IN_V10 : []),
  ];
  if (opened.length === 0) return settings;
  const providers = settings.socialPreview.providers;
  return normalizeGuildSettings({
    ...settings,
    socialPreview: {
      ...settings.socialPreview,
      providers: [...providers, ...opened.filter((provider) => !providers.includes(provider))],
    },
  });
};
export interface GuildSettingsAudit {
  readonly operationId: string;
  readonly revision: number;
  readonly userId: string;
  readonly at: number;
  readonly paths: readonly string[];
}
export interface GuildSettingsSnapshot {
  readonly schemaVersion?: number;
  readonly updatedAt?: number;
  readonly updatedBy?: string | null;
  readonly botId: string;
  readonly guildId: string;
  readonly revision: number;
  readonly settings: GuildSettings;
  readonly audit: readonly GuildSettingsAudit[];
  readonly lastOperationId: string;
}
export interface GuildSettingsActor {
  readonly botId: string;
  readonly guildId: string;
  readonly userId: string;
  readonly manager: boolean;
  readonly roleIds: readonly string[];
  readonly messageId?: string;
}
export interface OperatorCapabilities {
  readonly earthquake?: {
    readonly alerts: boolean;
    readonly reports: boolean;
  };
  readonly features: Readonly<Record<GuildFeature, boolean>>;
  readonly socialProviders: readonly string[];
  readonly maxRandomProbability: number;
  readonly minCooldownSeconds: number;
  readonly maxPreviewUrls: number;
}
export interface GuildSettingsRuntime {
  get(guildId: string): GuildSettingsSnapshot | undefined;
  isEnabled(
    guildId: string,
    feature: GuildFeature,
    channelId?: string,
    ancestors?: readonly string[],
  ): boolean;
}
export type GuildSettingsErrorCode =
  | 'forbidden'
  | 'expired'
  | 'invalid'
  | 'conflict'
  | 'unavailable'
  | 'pending';
export class GuildSettingsError extends Error {
  constructor(
    public readonly code: GuildSettingsErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'GuildSettingsError';
  }
}
export const defaultGuildSettings = (capabilities: OperatorCapabilities): GuildSettings => ({
  general: guildSettingsSchema.shape.general.parse(undefined),
  earthquake: guildSettingsSchema.shape.earthquake.parse(undefined),
  entertainment: entertainmentSettingsSchema.parse(undefined),
  moderationVote: guildSettingsSchema.shape.moderationVote.parse(undefined),
  threadVote: guildSettingsSchema.shape.threadVote.parse(undefined),
  announcements: guildSettingsSchema.shape.announcements.parse(undefined),
  threadManagement: guildSettingsSchema.shape.threadManagement.parse(undefined),
  features: guildSettingsSchema.shape.features.parse(
    Object.fromEntries(
      FEATURES.map((feature) => [
        feature,
        {
          enabled:
            capabilities.features[feature] &&
            ![
              'auto_reply',
              'social_preview',
              'guild_events',
              'channel_logging',
              'moderation_vote',
            ].includes(feature),
          mode: 'all',
          channelIds: [],
          excludedChannelIds: [],
        },
      ]),
    ),
  ),
  access: { mode: 'managers', roleIds: [], categories: [] },
  channels: { debug: null, event: null, giveaway: null },
  autoReply: {
    keywords: true,
    random: true,
    dice: true,
    reactions: true,
    probability: Math.min(0.005, capabilities.maxRandomProbability),
    cooldownSeconds: Math.max(5, capabilities.minCooldownSeconds),
  },
  socialPreview: {
    providers: [...capabilities.socialProviders],
    originalMessageStrategy: 'suppress',
    maxUrlsPerMessage: Math.min(1, capabilities.maxPreviewUrls),
    videoEnabled: true,
  },
});

export const cloneSettings = (settings: GuildSettings): GuildSettings => structuredClone(settings);
export const immutableSnapshot = (snapshot: GuildSettingsSnapshot): GuildSettingsSnapshot => {
  const freeze = (value: unknown): void => {
    if (value !== null && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  const copy = structuredClone(snapshot);
  freeze(copy);
  return copy;
};
export const changedSettingsPaths = (before: GuildSettings, after: GuildSettings): string[] => {
  const paths: string[] = [];
  const compare = (left: unknown, right: unknown, path: string): void => {
    if (JSON.stringify(left) === JSON.stringify(right)) return;
    if (
      left !== null &&
      right !== null &&
      typeof left === 'object' &&
      typeof right === 'object' &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        compare(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
          path ? `${path}.${key}` : key,
        );
      }
    } else paths.push(path);
  };
  compare(before, after, '');
  return paths;
};
