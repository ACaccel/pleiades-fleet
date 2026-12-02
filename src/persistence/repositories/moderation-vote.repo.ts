/**
 * `ModerationVoteRepo` — durable state for `/ban_user` and thread votes.
 *
 * Votes survive restarts so the plugin can reschedule their judgement.
 * Every state change is a conditional update on `status`, so a vote is
 * judged or cancelled at most once even when timers and restarts race.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { VoteThresholdMode } from '../../core/guild-settings';
import { err, ok, type Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { databaseErrorFrom } from '../error-translator';
import type { ModerationVoteDoc } from '../schemas/moderation-vote.schema';

type ModerationVoteKind = ModerationVoteDoc['kind'];
type ModerationVoteStatus = ModerationVoteDoc['status'];
export type ClosedModerationVoteStatus = Exclude<ModerationVoteStatus, 'open' | 'judging'>;

/** The pass threshold and, for a dynamic one, the activity it came from. */
export interface ModerationVoteThreshold {
  readonly mode: VoteThresholdMode;
  readonly required: number;
  readonly active?: number;
  /** The activity scan stopped at its message limit; `active` is a lower bound. */
  readonly activeCapped?: boolean;
  readonly ratioPercent?: number;
}

export interface ModerationVote {
  readonly id: string;
  readonly botId: string;
  readonly guildId: string;
  /** Text channel for `timeout`, thread for `thread_ban`. */
  readonly channelId: string;
  readonly messageId: string | null;
  readonly kind: ModerationVoteKind;
  readonly targetId: string;
  readonly initiatorId: string;
  readonly threshold: ModerationVoteThreshold;
  readonly voterRoleIds: readonly string[];
  readonly durationMinutes?: number;
  readonly endsAt: number;
  readonly status: ModerationVoteStatus;
  readonly createdAt: number;
  readonly closedAt?: number;
}

export type NewModerationVote = Omit<ModerationVote, 'messageId' | 'status' | 'closedAt'>;

/** Closed votes and abandoned records are purged this long after they end. */
export const MODERATION_VOTE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface ModerationVoteRepo {
  create(vote: NewModerationVote): Promise<Result<void, DatabaseError>>;
  /** Record the posted vote message; `false` when the vote is gone or already bound. */
  bindMessage(
    botId: string,
    id: string,
    messageId: string,
  ): Promise<Result<boolean, DatabaseError>>;
  /** Open votes of this bot, for restart recovery. */
  listOpen(botId: string): Promise<Result<readonly ModerationVote[], DatabaseError>>;
  /** Atomically move an open vote to `judging`; `undefined` when another caller won. */
  beginJudging(
    botId: string,
    id: string,
  ): Promise<Result<ModerationVote | undefined, DatabaseError>>;
  /** Close a vote still in `from`; `false` when its state already changed. */
  close(
    botId: string,
    id: string,
    from: 'open' | 'judging',
    status: ClosedModerationVoteStatus,
    now: number,
  ): Promise<Result<boolean, DatabaseError>>;
}

const moderationVoteFromDoc = (doc: ModerationVoteDoc): ModerationVote => ({
  id: doc._id,
  botId: doc.bot_id,
  guildId: doc.guild_id,
  channelId: doc.channel_id,
  messageId: doc.message_id ?? null,
  kind: doc.kind,
  targetId: doc.target_id,
  initiatorId: doc.initiator_id,
  threshold: {
    mode: doc.threshold.mode,
    required: doc.threshold.required,
    ...(doc.threshold.active === undefined ? {} : { active: doc.threshold.active }),
    ...(doc.threshold.active_capped === undefined
      ? {}
      : { activeCapped: doc.threshold.active_capped }),
    ...(doc.threshold.ratio_percent === undefined
      ? {}
      : { ratioPercent: doc.threshold.ratio_percent }),
  },
  voterRoleIds: [...doc.voter_role_ids],
  ...(doc.duration_minutes === undefined ? {} : { durationMinutes: doc.duration_minutes }),
  endsAt: doc.ends_at,
  status: doc.status,
  createdAt: doc.created_at,
  ...(doc.closed_at === undefined ? {} : { closedAt: doc.closed_at }),
});

export class MongoModerationVoteRepo implements ModerationVoteRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async create(vote: NewModerationVote): Promise<Result<void, DatabaseError>> {
    return this.execute('create', async () => {
      await this.conn.models.ModerationVote.create({
        _id: vote.id,
        bot_id: vote.botId,
        guild_id: vote.guildId,
        channel_id: vote.channelId,
        message_id: null,
        kind: vote.kind,
        target_id: vote.targetId,
        initiator_id: vote.initiatorId,
        threshold: {
          mode: vote.threshold.mode,
          required: vote.threshold.required,
          ...(vote.threshold.active === undefined ? {} : { active: vote.threshold.active }),
          ...(vote.threshold.activeCapped === undefined
            ? {}
            : { active_capped: vote.threshold.activeCapped }),
          ...(vote.threshold.ratioPercent === undefined
            ? {}
            : { ratio_percent: vote.threshold.ratioPercent }),
        },
        voter_role_ids: [...vote.voterRoleIds],
        ...(vote.durationMinutes === undefined ? {} : { duration_minutes: vote.durationMinutes }),
        ends_at: vote.endsAt,
        status: 'open',
        created_at: vote.createdAt,
        purge_at: new Date(vote.endsAt + MODERATION_VOTE_RETENTION_MS),
      });
    });
  }

  public async bindMessage(
    botId: string,
    id: string,
    messageId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('bindMessage', async () => {
      const result = await this.conn.models.ModerationVote.updateOne(
        { _id: id, bot_id: botId, message_id: null },
        { $set: { message_id: messageId } },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  public async listOpen(botId: string): Promise<Result<readonly ModerationVote[], DatabaseError>> {
    return this.execute('listOpen', async () => {
      const docs = await this.conn.models.ModerationVote.find({ bot_id: botId, status: 'open' })
        .lean<ModerationVoteDoc[]>()
        .exec();
      return docs.map(moderationVoteFromDoc);
    });
  }

  public async beginJudging(
    botId: string,
    id: string,
  ): Promise<Result<ModerationVote | undefined, DatabaseError>> {
    return this.execute('beginJudging', async () => {
      const doc = await this.conn.models.ModerationVote.findOneAndUpdate(
        { _id: id, bot_id: botId, status: 'open' },
        { $set: { status: 'judging' } },
        { new: true, runValidators: true },
      )
        .lean<ModerationVoteDoc>()
        .exec();
      return doc ? moderationVoteFromDoc(doc) : undefined;
    });
  }

  public async close(
    botId: string,
    id: string,
    from: 'open' | 'judging',
    status: ClosedModerationVoteStatus,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('close', async () => {
      const result = await this.conn.models.ModerationVote.updateOne(
        { _id: id, bot_id: botId, status: from },
        {
          $set: {
            status,
            closed_at: now,
            purge_at: new Date(now + MODERATION_VOTE_RETENTION_MS),
          },
        },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  private async execute<T>(
    operation: string,
    task: () => Promise<T>,
  ): Promise<Result<T, DatabaseError>> {
    try {
      return ok(await task());
    } catch (raw: unknown) {
      return err(databaseErrorFrom(raw, { operation: `MongoModerationVoteRepo.${operation}` }));
    }
  }
}
