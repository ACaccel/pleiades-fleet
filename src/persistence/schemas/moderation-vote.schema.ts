import { Schema } from 'mongoose';
import { VOTE_THRESHOLD_MODES } from '../../core/guild-settings';

const MODERATION_VOTE_KINDS = ['timeout', 'thread_ban'] as const;
const MODERATION_VOTE_STATUSES = ['open', 'judging', 'passed', 'failed', 'cancelled'] as const;

/** How the pass threshold was fixed when the vote started. */
const thresholdSchema = new Schema(
  {
    mode: { type: String, enum: VOTE_THRESHOLD_MODES, required: true },
    required: { type: Number, required: true, min: 2 },
    active: { type: Number, min: 0 },
    active_capped: Boolean,
    ratio_percent: { type: Number, min: 1, max: 100 },
  },
  { _id: false, strict: 'throw' },
);

/**
 * One moderation vote, shared by `/ban_user` (`timeout`) and
 * `/thread voteban` (`thread_ban`). `purge_at` drives the TTL: it starts
 * 30 days after the deadline and is reset to 30 days after closure.
 */
export const moderationVoteSchema = new Schema(
  {
    _id: { type: String, required: true },
    bot_id: { type: String, required: true },
    guild_id: { type: String, required: true },
    channel_id: { type: String, required: true },
    message_id: { type: String, default: null },
    kind: { type: String, enum: MODERATION_VOTE_KINDS, required: true },
    target_id: { type: String, required: true },
    initiator_id: { type: String, required: true },
    threshold: { type: thresholdSchema, required: true },
    voter_role_ids: { type: [String], required: true },
    duration_minutes: { type: Number, min: 1, max: 5 },
    ends_at: { type: Number, required: true },
    status: { type: String, enum: MODERATION_VOTE_STATUSES, required: true },
    created_at: { type: Number, required: true },
    closed_at: Number,
    purge_at: { type: Date, required: true },
  },
  { collection: 'moderation_votes', strict: 'throw', versionKey: false },
);

moderationVoteSchema.index({ bot_id: 1, status: 1 });
moderationVoteSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });

export interface ModerationVoteDoc {
  readonly _id: string;
  readonly bot_id: string;
  readonly guild_id: string;
  readonly channel_id: string;
  readonly message_id: string | null;
  readonly kind: (typeof MODERATION_VOTE_KINDS)[number];
  readonly target_id: string;
  readonly initiator_id: string;
  readonly threshold: {
    readonly mode: (typeof VOTE_THRESHOLD_MODES)[number];
    readonly required: number;
    readonly active?: number;
    readonly active_capped?: boolean;
    readonly ratio_percent?: number;
  };
  readonly voter_role_ids: readonly string[];
  readonly duration_minutes?: number;
  readonly ends_at: number;
  readonly status: (typeof MODERATION_VOTE_STATUSES)[number];
  readonly created_at: number;
  readonly closed_at?: number;
  readonly purge_at: Date;
}
