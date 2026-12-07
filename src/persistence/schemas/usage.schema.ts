import { Schema, type InferSchemaType } from 'mongoose';

/**
 * How a counted feature relates to members, so reports can tell member
 * activity from bot output:
 *
 * - `interaction`: a member used a command, context menu or component.
 * - `response`: the bot answered a member's message by itself (auto-reply,
 *   link preview, gallery, AI chat reply).
 * - `broadcast`: the bot posted with no member trigger (feeds, earthquakes,
 *   relayed notifications).
 * - `baseline`: guild activity the bot only observes (`guild:messages`).
 */
const USAGE_KINDS = ['interaction', 'response', 'broadcast', 'baseline'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

/**
 * Daily use count of one feature by one bot in this guild. `day` is
 * `YYYY-MM-DD` in the usage time zone (`usage.timeZone`), `feature` a stable
 * id such as `cmd:/talk` or `auto_reply:keyword`. Counts only, kept forever.
 * `source: 'backfill'` marks rows imported from interaction logs; a live
 * write to the same row clears it. Read and write through `UsageRepo`.
 */
export const usageDailySchema = new Schema(
  {
    bot: { type: String, required: true },
    day: { type: String, required: true },
    feature: { type: String, required: true },
    kind: { type: String, required: true, enum: USAGE_KINDS },
    count: { type: Number, required: true },
    source: { type: String, required: false, enum: ['backfill'] },
  },
  { collection: 'usage_daily' },
);

usageDailySchema.index({ bot: 1, day: 1, feature: 1 }, { unique: true });

export type UsageDailyDoc = InferSchemaType<typeof usageDailySchema>;

/**
 * One member's daily activity with one bot in this guild: human messages
 * they sent and how often they used the bot (interactions plus the
 * messages the bot answered). Holds the member ID only, never content, and
 * expires through the TTL index on `expires_at` (end of `day` plus
 * `usage.memberRetentionDays`). Read and write through `UsageRepo`.
 */
export const usageMemberDailySchema = new Schema(
  {
    bot: { type: String, required: true },
    day: { type: String, required: true },
    member: { type: String, required: true },
    messages: { type: Number, required: true, default: 0 },
    interactions: { type: Number, required: true, default: 0 },
    expires_at: { type: Date, required: true },
  },
  { collection: 'usage_members_daily' },
);

usageMemberDailySchema.index({ bot: 1, day: 1, member: 1 }, { unique: true });
usageMemberDailySchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export type UsageMemberDailyDoc = InferSchemaType<typeof usageMemberDailySchema>;

/**
 * One bot's presence in the usage hub guild's database (`usage.hubGuildId`):
 * the guilds it serves and whether it writes file logs, so the operator
 * digest knows which guild databases and log trees to read, and the
 * personality key operators know it by. One document per bot, replaced on every write. Read and write through `BotPresenceRepo`.
 */
export const botPresenceSchema = new Schema(
  {
    bot: { type: String, required: true },
    // Absent in entries written before the key was published.
    key: { type: String, required: false },
    name: { type: String, required: true },
    guilds: {
      type: [
        new Schema(
          { id: { type: String, required: true }, name: { type: String, required: true } },
          { _id: false },
        ),
      ],
      required: true,
      default: [],
    },
    logDirAvailable: { type: Boolean, required: true },
    usageEnabled: { type: Boolean, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'ops_bot_presence' },
);

botPresenceSchema.index({ bot: 1 }, { unique: true });

export type BotPresenceDoc = InferSchemaType<typeof botPresenceSchema>;
