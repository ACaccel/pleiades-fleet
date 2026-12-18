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

const BALLOT_CHOICES = ['yes', 'no'] as const;
const PUNISH_MODES = ['timeout', 'message_ban'] as const;
/** Written for earlier releases, which read a `timeout` vote without it as a reaction poll. */
const BALLOT_MODES = ['button'] as const;

/**
 * One moderation vote, shared by `/vote timeout` (`timeout`) and
 * `/thread voteban` (`thread_ban`). `purge_at` drives the TTL: it starts
 * 30 days after the deadline and is reset to 30 days after closure.
 * Members vote with buttons; ballots are kept here, keyed by voter ID.
 * Thread votes hold `open_lock` while undecided so the
 * partial unique indexes allow one open vote per target and per initiator
 * in a thread. A passed `timeout` vote records how it punished the target
 * (`punish_mode`) and until when (`punished_until`), so a restart restores
 * the bot-enforced restrictions still in force.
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
    ban_duration_seconds: { type: Number, min: 1, max: 604800 },
    ban_duration_minutes: { type: Number, min: 1, max: 10080 },
    ban_duration_hours: { type: Number, min: 1, max: 168 },
    ends_at: { type: Number, required: true },
    status: { type: String, enum: MODERATION_VOTE_STATUSES, required: true },
    created_at: { type: Number, required: true },
    closed_at: Number,
    purge_at: { type: Date, required: true },
    ballot_mode: { type: String, enum: BALLOT_MODES },
    ballots: { type: Map, of: { type: String, enum: BALLOT_CHOICES } },
    open_lock: Boolean,
    judged_by: String,
    punish_mode: { type: String, enum: PUNISH_MODES },
    punished_until: Number,
  },
  { collection: 'moderation_votes', strict: 'throw', versionKey: false },
);

moderationVoteSchema.index({ bot_id: 1, status: 1 });
moderationVoteSchema.index({ purge_at: 1 }, { expireAfterSeconds: 0 });
moderationVoteSchema.index(
  { bot_id: 1, channel_id: 1, target_id: 1 },
  { unique: true, partialFilterExpression: { open_lock: true }, name: 'one_open_vote_per_target' },
);
moderationVoteSchema.index(
  { bot_id: 1, channel_id: 1, initiator_id: 1 },
  {
    unique: true,
    partialFilterExpression: { open_lock: true },
    name: 'one_open_vote_per_initiator',
  },
);
moderationVoteSchema.index({ bot_id: 1, channel_id: 1, target_id: 1, closed_at: -1 });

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
  /** The ban length of a thread vote. */
  readonly ban_duration_seconds?: number;
  /** The ban length of a thread vote stored in an earlier unit; read only. */
  readonly ban_duration_minutes?: number;
  readonly ban_duration_hours?: number;
  readonly ends_at: number;
  readonly status: (typeof MODERATION_VOTE_STATUSES)[number];
  readonly created_at: number;
  readonly closed_at?: number;
  readonly purge_at: Date;
  /** Absent on votes stored before it existed: reactions for `timeout`, buttons for `thread_ban`. */
  readonly ballot_mode?: (typeof BALLOT_MODES)[number];
  readonly ballots?: Readonly<Record<string, (typeof BALLOT_CHOICES)[number]>>;
  readonly open_lock?: boolean;
  /** Process that switched the vote to `judging`; see `reopenInterrupted`. */
  readonly judged_by?: string;
  /** Passed `timeout` votes stored since the message-ban fallback existed. */
  readonly punish_mode?: (typeof PUNISH_MODES)[number];
  /** Epoch milliseconds the recorded punishment ends. */
  readonly punished_until?: number;
}
