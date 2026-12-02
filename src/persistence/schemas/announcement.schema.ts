import { Schema } from 'mongoose';

/** Presentation accents a publisher may choose; mapped to shared colour tokens on render. */
export const ANNOUNCEMENT_ACCENTS = [
  'info',
  'success',
  'warning',
  'error',
  'celebration',
  'neutral',
] as const;

export const ANNOUNCEMENT_STATUSES = [
  'scheduled',
  'publishing',
  'published',
  'failed',
  'missed',
  'cancelled',
  'deleted',
] as const;

/** Why a publish attempt did not post; shown to staff in `/announce manage`. */
export const ANNOUNCEMENT_FAILURES = [
  'interrupted',
  'feature_disabled',
  'channel_unavailable',
  'bot_permissions',
  'publisher_unavailable',
  'publisher_unauthorized',
  'publisher_permissions',
  'role_unavailable',
  'role_not_mentionable',
  'image_unavailable',
  'send_failed',
] as const;

/** Upper bounds shared by the modal, validation and the stored document. */
export const ANNOUNCEMENT_TITLE_MAX = 100;
export const ANNOUNCEMENT_BODY_MAX = 3000;
/**
 * Largest image stored for a scheduled post; below Discord's smallest bot
 * upload limit. The bytes live in the post's document because the alternatives
 * fail: Discord attachment URLs carry expiring signatures, so storing only the
 * URL would break scheduled posts; re-hosting in a staging channel would need
 * another configured channel and its permissions; and 8 MiB stays well within
 * MongoDB's 16 MiB document limit, so GridFS is unnecessary.
 */
export const ANNOUNCEMENT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

const imageSchema = new Schema(
  {
    name: { type: String, required: true, maxlength: 100 },
    content_type: { type: String, required: true },
    size: { type: Number, required: true, min: 1, max: ANNOUNCEMENT_IMAGE_MAX_BYTES },
    data: Buffer,
  },
  { _id: false, strict: 'throw' },
);

/**
 * One announcement written through `/announce`, keyed by a random ID and
 * isolated by bot ID. An image's bytes stay in `image.data` only until the
 * post is published or cancelled, because Discord attachment URLs expire;
 * failed and missed posts keep them so staff can still publish.
 *
 * `purge_at` drives the TTL index: published, cancelled and deleted posts are
 * purged 90 days after they end, failed and missed ones 30 days after they
 * fail, and a scheduled post at the latest 90 days after its publish time.
 * `claimed_by` marks the process publishing the post; `revision` is compared
 * by content edits so concurrent edits cannot overwrite each other.
 */
export const announcementSchema = new Schema(
  {
    _id: { type: String, required: true },
    bot_id: { type: String, required: true },
    guild_id: { type: String, required: true },
    channel_id: { type: String, required: true },
    author_id: { type: String, required: true },
    title: { type: String, default: null, maxlength: ANNOUNCEMENT_TITLE_MAX },
    body: { type: String, required: true, maxlength: ANNOUNCEMENT_BODY_MAX },
    role_id: { type: String, default: null },
    accent: { type: String, enum: ANNOUNCEMENT_ACCENTS, required: true },
    show_author: { type: Boolean, required: true },
    image: { type: imageSchema, default: null },
    status: { type: String, enum: ANNOUNCEMENT_STATUSES, required: true },
    publish_at: { type: Number, required: true },
    message_id: { type: String, default: null },
    line_message_id: String,
    published_at: Number,
    published_by: String,
    failure: { type: String, enum: ANNOUNCEMENT_FAILURES },
    claimed_by: String,
    revision: { type: Number, required: true, min: 0 },
    created_at: { type: Number, required: true },
    updated_at: { type: Number, required: true },
    purge_at: { type: Date, required: true },
  },
  { collection: 'announcements', strict: 'throw', versionKey: false },
);

announcementSchema.index({ bot_id: 1, status: 1, publish_at: 1 });
announcementSchema.index({ bot_id: 1, published_at: -1 });
announcementSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

export interface AnnouncementDoc {
  readonly _id: string;
  readonly bot_id: string;
  readonly guild_id: string;
  readonly channel_id: string;
  readonly author_id: string;
  readonly title: string | null;
  readonly body: string;
  readonly role_id: string | null;
  readonly accent: (typeof ANNOUNCEMENT_ACCENTS)[number];
  readonly show_author: boolean;
  readonly image: {
    readonly name: string;
    readonly content_type: string;
    readonly size: number;
    /** A Node `Buffer` on write; lean reads may return a BSON `Binary`. */
    readonly data?: unknown;
  } | null;
  readonly status: (typeof ANNOUNCEMENT_STATUSES)[number];
  readonly publish_at: number;
  readonly message_id: string | null;
  /** The plain-text ping line sent before the card; absent without a role and on older posts. */
  readonly line_message_id?: string;
  readonly published_at?: number;
  readonly published_by?: string;
  readonly failure?: (typeof ANNOUNCEMENT_FAILURES)[number];
  /** Process that claimed the post for publishing; see `failInterrupted`. */
  readonly claimed_by?: string;
  readonly revision: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly purge_at: Date;
}
