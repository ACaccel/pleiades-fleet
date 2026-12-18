import { z } from 'zod';

export const GUILD_SETTINGS_SCHEMA_VERSION = 13;

/** The longest ban a thread vote may impose: one week. */
export const MAX_THREAD_VOTE_BAN_SECONDS = 7 * 24 * 60 * 60;

/** How a vote's pass threshold is chosen when the vote starts. */
export const VOTE_THRESHOLD_MODES = ['fixed', 'dynamic'] as const;
export type VoteThresholdMode = (typeof VOTE_THRESHOLD_MODES)[number];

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
  'change_avatar',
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
/**
 * A file in the guild image store (`src/infra/guild-images`): the SHA-256 of
 * its bytes and its image type, so a name can never leave its directory.
 */
export const STORED_IMAGE_NAME = /^[0-9a-f]{64}\.(?:png|jpg|gif|webp)$/;
const storedImage = z.string().regex(STORED_IMAGE_NAME);
const uniqueNames = (items: readonly { readonly name: string }[]): boolean =>
  new Set(items.map((item) => item.name.toLowerCase())).size === items.length;
/** Personas and rotation profiles; also the autocomplete and select option limit. */
export const GUILD_IMAGE_ENTRY_LIMIT = 25;
const personaSchema = z
  .object({
    /** Also the bot's server nickname, which Discord caps at 32 characters. */
    name: z.string().min(1).max(32),
    colorRoleId: snowflake.nullable(),
    avatarFile: storedImage,
  })
  .strict();
export type Persona = z.infer<typeof personaSchema>;
const personaSettingsSchema = z
  .object({
    /** Minimum gap between two `/change_avatar` switches in one server. */
    cooldownMinutes: z.number().int().min(10).max(1440),
    items: z.array(personaSchema).max(GUILD_IMAGE_ENTRY_LIMIT).refine(uniqueNames),
  })
  .strict()
  .prefault({ cooldownMinutes: 10, items: [] });
const isCalendarDate = (value: string): boolean => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isCalendarDate);
const profileSchema = z
  .object({
    /** The server name Discord accepts: 2 to 100 characters. */
    name: z.string().min(2).max(100),
    iconFile: storedImage,
  })
  .strict();
export type GuildProfile = z.infer<typeof profileSchema>;
/** Lower bound of the rotation interval; renaming a server more often invites rate limits. */
export const PROFILE_ROTATION_MIN_MINUTES = 10;
const rotationMinutes = z.number().int().min(PROFILE_ROTATION_MIN_MINUTES).max(10080);
const profileRotationSchema = z
  .object({
    enabled: z.boolean(),
    minIntervalMinutes: rotationMinutes,
    maxIntervalMinutes: rotationMinutes,
    /** Optional inclusive date range in the server's time zone. */
    startDate: calendarDate.nullable(),
    endDate: calendarDate.nullable(),
    profiles: z.array(profileSchema).max(GUILD_IMAGE_ENTRY_LIMIT).refine(uniqueNames),
  })
  .strict()
  .refine((rotation) => rotation.minIntervalMinutes <= rotation.maxIntervalMinutes)
  .refine(
    (rotation) =>
      rotation.startDate === null ||
      rotation.endDate === null ||
      rotation.startDate <= rotation.endDate,
  )
  .refine((rotation) => !rotation.enabled || rotation.profiles.length > 0)
  .prefault({
    enabled: false,
    minIntervalMinutes: 10,
    maxIntervalMinutes: 60,
    startDate: null,
    endDate: null,
    profiles: [],
  });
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
        thresholdMode: 'fixed',
        threshold: 5,
        activeRatioPercent: 30,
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
        banDurationSeconds: z.number().int().min(1).max(MAX_THREAD_VOTE_BAN_SECONDS),
        voterRoleIds: ids,
      })
      .strict()
      .prefault({
        thresholdMode: 'dynamic',
        threshold: 5,
        activeRatioPercent: 30,
        voteWindowMinutes: 10,
        banDurationSeconds: 24 * 60 * 60,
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
    personas: personaSettingsSchema,
    profileRotation: profileRotationSchema,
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
        probability: z.number().min(0).max(1),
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
  if (!isRecord(value) || !isRecord(value.entertainment)) return guildSettingsSchema.parse(value);
  return guildSettingsSchema.parse({
    ...value,
    entertainment: Object.fromEntries(
      Object.entries(value.entertainment).filter(
        ([command]) => !RETIRED_ENTERTAINMENT_COMMANDS.includes(command),
      ),
    ),
  });
};

/** Move the thread vote ban length to the next smaller unit, sixty to one. */
const renameBanDuration = (value: unknown, from: string, to: string): unknown => {
  if (!isRecord(value) || !isRecord(value.threadVote)) return value;
  const { [from]: length, ...threadVote } = value.threadVote;
  return {
    ...value,
    threadVote: typeof length === 'number' ? { ...threadVote, [to]: length * 60 } : threadVote,
  };
};

/**
 * Steps that upgrade stored settings by one version, keyed by the version they
 * read. A schema bump adds the step for the previous version; records older
 * than the oldest step are refused rather than guessed at.
 */
const UPGRADE_STEPS: Readonly<Record<number, (value: unknown) => unknown>> = {
  // Personas and profile rotation start empty and off; `/change_avatar` was
  // open to every member before it needed a switch, so it starts on.
  10: (value) =>
    isRecord(value)
      ? {
          ...value,
          entertainment: {
            ...(isRecord(value.entertainment) ? value.entertainment : {}),
            change_avatar: { enabled: true, cooldownSeconds: 0 },
          },
          personas: personaSettingsSchema.parse(undefined),
          profileRotation: profileRotationSchema.parse(undefined),
        }
      : value,
  // The thread vote ban length moved from whole hours to minutes, then to seconds.
  11: (value) => renameBanDuration(value, 'banDurationHours', 'banDurationMinutes'),
  12: (value) => renameBanDuration(value, 'banDurationMinutes', 'banDurationSeconds'),
};

/** Older stored versions the repository upgrades on read. */
export const UPGRADABLE_GUILD_SETTINGS_VERSIONS: readonly number[] = Object.keys(UPGRADE_STEPS)
  .map(Number)
  .sort((left, right) => left - right);

/**
 * Bring settings stored under `fromVersion` to the current schema version.
 *
 * @throws {Error} when a version between `fromVersion` and the current one has
 *   no upgrade step.
 */
export const upgradeGuildSettings = (fromVersion: number, value: unknown): GuildSettings => {
  let upgraded = value;
  for (let version = fromVersion; version < GUILD_SETTINGS_SCHEMA_VERSION; version++) {
    const step = UPGRADE_STEPS[version];
    if (step === undefined)
      throw new Error(`Guild settings schema version ${String(version)} cannot be upgraded`);
    upgraded = step(upgraded);
  }
  return normalizeGuildSettings(upgraded);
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
  /** The deployment offers `/change_avatar`, whose personas each server manages. */
  readonly personas?: boolean;
  /** The deployment runs the server profile rotation plugin. */
  readonly profileRotation?: boolean;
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
  'forbidden' | 'expired' | 'invalid' | 'conflict' | 'unavailable' | 'pending';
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
  personas: personaSettingsSchema.parse(undefined),
  profileRotation: profileRotationSchema.parse(undefined),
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
