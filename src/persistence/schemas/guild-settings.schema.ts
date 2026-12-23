import { Schema } from 'mongoose';
import {
  CATEGORIES,
  VOTE_THRESHOLD_MODES,
  GUILD_SETTINGS_SCHEMA_VERSION,
  UPGRADABLE_GUILD_SETTINGS_VERSIONS,
  ENTERTAINMENT_COMMANDS,
  FEATURES,
  type GuildSettingsSnapshot,
} from '../../core/guild-settings';

const nestedOptions = { _id: false, strict: 'throw' as const };
const featureSchema = new Schema(
  {
    enabled: { type: Boolean, required: true },
    mode: { type: String, enum: ['all', 'allowlist'], required: true },
    channelIds: { type: [String], required: true },
    excludedChannelIds: { type: [String], required: true },
  },
  nestedOptions,
);
const entertainmentCommandSchema = new Schema(
  {
    enabled: { type: Boolean, required: true, default: true },
    cooldownSeconds: { type: Number, required: true, min: 0, max: 86400, default: 0 },
  },
  nestedOptions,
);
const settingsSchema = new Schema(
  {
    earthquake: {
      type: new Schema(
        {
          alertsEnabled: { type: Boolean, required: true },
          reportsEnabled: { type: Boolean, required: true },
          channelId: { type: String, default: null },
          roleId: { type: String, default: null },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({
        alertsEnabled: false,
        reportsEnabled: false,
        channelId: null,
        roleId: null,
      }),
    },
    general: {
      type: new Schema(
        {
          language: { type: String, required: true, enum: ['inherit', 'en', 'zh-TW'] },
          timeZone: { type: String, default: null },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({ language: 'inherit', timeZone: null }),
    },
    entertainment: {
      type: new Schema(
        Object.fromEntries(
          ENTERTAINMENT_COMMANDS.map((command) => [
            command,
            {
              type: entertainmentCommandSchema,
              required: true,
              default: () => ({ enabled: true, cooldownSeconds: 0 }),
            },
          ]),
        ),
        nestedOptions,
      ),
      required: true,
      default: () => ({}),
    },
    moderationVote: {
      type: new Schema(
        {
          thresholdMode: { type: String, required: true, enum: VOTE_THRESHOLD_MODES },
          threshold: { type: Number, required: true, min: 2, max: 50 },
          activeRatioPercent: { type: Number, required: true, min: 1, max: 100 },
          voteWindowSeconds: { type: Number, required: true, min: 10, max: 600 },
          durationMinutes: { type: Number, required: true, min: 1, max: 5 },
          voterRoleIds: { type: [String], required: true },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({
        thresholdMode: 'fixed',
        threshold: 5,
        activeRatioPercent: 30,
        voteWindowSeconds: 60,
        durationMinutes: 1,
        voterRoleIds: [],
      }),
    },
    threadVote: {
      type: new Schema(
        {
          thresholdMode: { type: String, required: true, enum: VOTE_THRESHOLD_MODES },
          threshold: { type: Number, required: true, min: 2, max: 50 },
          activeRatioPercent: { type: Number, required: true, min: 1, max: 100 },
          voteWindowMinutes: { type: Number, required: true, min: 1, max: 1440 },
          banDurationSeconds: { type: Number, required: true, min: 1, max: 604800 },
          voterRoleIds: { type: [String], required: true },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({
        thresholdMode: 'dynamic',
        threshold: 5,
        activeRatioPercent: 30,
        voteWindowMinutes: 10,
        voterRoleIds: [],
      }),
    },
    announcements: {
      type: new Schema({ publisherRoleIds: { type: [String], required: true } }, nestedOptions),
      required: true,
      default: () => ({ publisherRoleIds: [] }),
    },
    threadManagement: {
      type: new Schema(
        {
          claimReviewerUserIds: { type: [String], required: true },
          claimReviewerRoleIds: { type: [String], required: true },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({ claimReviewerUserIds: [], claimReviewerRoleIds: [] }),
    },
    personas: {
      type: new Schema(
        {
          cooldownMinutes: { type: Number, required: true, min: 10, max: 1440 },
          items: {
            type: [
              new Schema(
                {
                  name: { type: String, required: true },
                  colorRoleId: { type: String, default: null },
                  avatarFile: { type: String, required: true },
                },
                nestedOptions,
              ),
            ],
            required: true,
          },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({ cooldownMinutes: 10, items: [] }),
    },
    profileRotation: {
      type: new Schema(
        {
          enabled: { type: Boolean, required: true },
          minIntervalMinutes: { type: Number, required: true, min: 10, max: 10080 },
          maxIntervalMinutes: { type: Number, required: true, min: 10, max: 10080 },
          startDate: { type: String, default: null },
          endDate: { type: String, default: null },
          profiles: {
            type: [
              new Schema(
                {
                  name: { type: String, required: true },
                  iconFile: { type: String, required: true },
                },
                nestedOptions,
              ),
            ],
            required: true,
          },
        },
        nestedOptions,
      ),
      required: true,
      default: () => ({
        enabled: false,
        minIntervalMinutes: 10,
        maxIntervalMinutes: 60,
        startDate: null,
        endDate: null,
        profiles: [],
      }),
    },
    features: {
      type: new Schema(
        Object.fromEntries(
          FEATURES.map((feature) => [feature, { type: featureSchema, required: true }]),
        ),
        nestedOptions,
      ),
      required: true,
    },
    access: {
      type: new Schema(
        {
          mode: { type: String, enum: ['managers', 'roles', 'everyone'], required: true },
          roleIds: { type: [String], required: true },
          categories: { type: [String], enum: CATEGORIES, required: true },
        },
        nestedOptions,
      ),
      required: true,
    },
    channels: {
      type: new Schema(
        {
          debug: { type: String, default: null },
          event: { type: String, default: null },
          giveaway: { type: String, default: null },
        },
        nestedOptions,
      ),
      required: true,
    },
    autoReply: {
      type: new Schema(
        {
          keywords: { type: Boolean, required: true },
          random: { type: Boolean, required: true },
          dice: { type: Boolean, required: true },
          reactions: { type: Boolean, required: true },
          probability: { type: Number, required: true, min: 0, max: 1 },
          cooldownSeconds: { type: Number, required: true, min: 0, max: 86400 },
        },
        nestedOptions,
      ),
      required: true,
    },
    socialPreview: {
      type: new Schema(
        {
          providers: { type: [String], required: true },
          originalMessageStrategy: {
            type: String,
            enum: ['suppress', 'leave', 'delete'],
            required: true,
          },
          maxUrlsPerMessage: { type: Number, required: true, min: 1, max: 5 },
          videoEnabled: { type: Boolean, required: true },
        },
        nestedOptions,
      ),
      required: true,
    },
  },
  nestedOptions,
);
const auditSchema = new Schema(
  {
    operationId: { type: String, required: true },
    revision: { type: Number, required: true },
    userId: { type: String, required: true },
    at: { type: Number, required: true },
    paths: { type: [String], required: true },
  },
  nestedOptions,
);
export type GuildSettingsDoc = GuildSettingsSnapshot & {
  readonly schemaVersion: number;
  readonly updatedAt: number;
  readonly updatedBy: string | null;
};
export const guildSettingsSchema = new Schema<GuildSettingsDoc>(
  {
    schemaVersion: {
      type: Number,
      required: true,
      enum: [...UPGRADABLE_GUILD_SETTINGS_VERSIONS, GUILD_SETTINGS_SCHEMA_VERSION],
      default: GUILD_SETTINGS_SCHEMA_VERSION,
    },
    updatedAt: { type: Number, required: true, default: Date.now },
    updatedBy: { type: String, default: null },
    botId: { type: String, required: true },
    guildId: { type: String, required: true },
    revision: { type: Number, required: true, min: 0 },
    settings: { type: settingsSchema, required: true },
    audit: { type: [auditSchema], required: true },
    lastOperationId: { type: String, required: true },
  },
  { strict: 'throw', versionKey: false },
);
/**
 * One record per application (`botId`) and guild: a concurrent first `seed`
 * hits the duplicate key and reads the winner's record instead.
 */
guildSettingsSchema.index({ botId: 1, guildId: 1 }, { unique: true });
