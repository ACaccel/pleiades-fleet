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
export type BallotChoice = 'yes' | 'no';
/**
 * How members vote: Yes/No buttons with stored ballots, or 👍 reactions on
 * the vote message (`/ban_user` votes started before buttons existed).
 */
type BallotMode = 'reaction' | 'button';
/** How a passed `timeout` vote punished its target. */
type VotePunishMode = NonNullable<ModerationVoteDoc['punish_mode']>;
export type CreateModerationVoteOutcome = 'created' | 'target_busy' | 'initiator_busy';
export type BallotOutcome =
  | { readonly status: 'cast' | 'retracted'; readonly vote: ModerationVote }
  | { readonly status: 'closed' };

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
  /** Thread votes: how long a pass bans the target, fixed when the vote starts. */
  readonly banDurationHours?: number;
  readonly endsAt: number;
  readonly status: ModerationVoteStatus;
  readonly createdAt: number;
  readonly closedAt?: number;
  readonly ballotMode: BallotMode;
  /** Button votes only: each voter's current choice, keyed by user ID. */
  readonly ballots?: Readonly<Record<string, BallotChoice>>;
  /** Passed `timeout` votes: the punishment applied and when it ends. */
  readonly punishment?: { readonly mode: VotePunishMode; readonly until: number };
}

export type NewModerationVote = Omit<
  ModerationVote,
  'messageId' | 'status' | 'closedAt' | 'ballots' | 'punishment'
>;

/** The stored mode, or the one a vote stored before `ballot_mode` existed used. */
const ballotModeOf = (doc: Pick<ModerationVoteDoc, 'kind' | 'ballot_mode'>): BallotMode =>
  doc.ballot_mode ?? (doc.kind === 'thread_ban' ? 'button' : 'reaction');

/** Closed votes and abandoned records are purged this long after they end. */
export const MODERATION_VOTE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface ModerationVoteRepo {
  /**
   * Store a new open vote. A thread vote is refused while the same thread has
   * an undecided vote against the target or by the initiator.
   */
  create(vote: NewModerationVote): Promise<Result<CreateModerationVoteOutcome, DatabaseError>>;
  find(botId: string, id: string): Promise<Result<ModerationVote | undefined, DatabaseError>>;
  /** Record the posted vote message; `false` when the vote is gone or already bound. */
  bindMessage(
    botId: string,
    id: string,
    messageId: string,
  ): Promise<Result<boolean, DatabaseError>>;
  /** Open votes of this bot, for restart recovery. */
  listOpen(botId: string): Promise<Result<readonly ModerationVote[], DatabaseError>>;
  /**
   * Return this bot's `judging` votes claimed by any other process to `open`.
   * One process judges a bot's votes, so such a vote was interrupted by a
   * restart and would otherwise hold its one-open-vote lock until purged.
   */
  reopenInterrupted(botId: string, processId: string): Promise<Result<number, DatabaseError>>;
  /**
   * Atomically move an open vote to `judging` for `processId`; `undefined`
   * when another caller won.
   */
  beginJudging(
    botId: string,
    id: string,
    processId: string,
  ): Promise<Result<ModerationVote | undefined, DatabaseError>>;
  /** Close a vote still in `from`; `false` when its state already changed. */
  close(
    botId: string,
    id: string,
    from: 'open' | 'judging',
    status: ClosedModerationVoteStatus,
    now: number,
  ): Promise<Result<boolean, DatabaseError>>;
  /**
   * Record a voter's choice on an open button vote before its deadline.
   * Repeating the current choice retracts it; another choice replaces it.
   * A reaction vote is reported as closed.
   */
  castBallot(
    botId: string,
    id: string,
    userId: string,
    choice: BallotChoice,
    now: number,
  ): Promise<Result<BallotOutcome, DatabaseError>>;
  /** Store the punishment a judged vote applied; `false` when the vote is gone. */
  recordPunishment(
    botId: string,
    id: string,
    mode: VotePunishMode,
    until: number,
  ): Promise<Result<boolean, DatabaseError>>;
  /** This bot's votes whose recorded punishment is still in force at `now`. */
  listPunishing(
    botId: string,
    now: number,
  ): Promise<Result<readonly ModerationVote[], DatabaseError>>;
  /** Whether a thread vote against `targetId` in this thread failed at or after `since`. */
  hasRecentFailure(
    botId: string,
    channelId: string,
    targetId: string,
    since: number,
  ): Promise<Result<boolean, DatabaseError>>;
}

const SNOWFLAKE = /^\d{17,20}$/;

const moderationVoteFromDoc = (doc: ModerationVoteDoc): ModerationVote => {
  const ballotMode = ballotModeOf(doc);
  return {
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
    ...(doc.ban_duration_hours === undefined ? {} : { banDurationHours: doc.ban_duration_hours }),
    endsAt: doc.ends_at,
    status: doc.status,
    createdAt: doc.created_at,
    ...(doc.closed_at === undefined ? {} : { closedAt: doc.closed_at }),
    ballotMode,
    ...(ballotMode === 'button' ? { ballots: { ...(doc.ballots ?? {}) } } : {}),
    ...(doc.punish_mode === undefined || doc.punished_until === undefined
      ? {}
      : { punishment: { mode: doc.punish_mode, until: doc.punished_until } }),
  };
};

export class MongoModerationVoteRepo implements ModerationVoteRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async create(
    vote: NewModerationVote,
  ): Promise<Result<CreateModerationVoteOutcome, DatabaseError>> {
    return this.execute('create', async () => {
      const locked = vote.kind === 'thread_ban';
      // The partial unique indexes enforce the one-open-vote rules.
      if (locked) await this.conn.models.ModerationVote.init();
      try {
        await this.insert(vote, locked);
        return 'created';
      } catch (raw: unknown) {
        if (
          !locked ||
          databaseErrorFrom(raw, { operation: 'MongoModerationVoteRepo.create' }).code !==
            'DATABASE_DUPLICATE_KEY'
        )
          throw raw;
        const busy = await this.conn.models.ModerationVote.exists({
          bot_id: vote.botId,
          channel_id: vote.channelId,
          target_id: vote.targetId,
          open_lock: true,
        }).exec();
        return busy ? 'target_busy' : 'initiator_busy';
      }
    });
  }

  private async insert(vote: NewModerationVote, locked: boolean): Promise<void> {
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
      ...(vote.banDurationHours === undefined ? {} : { ban_duration_hours: vote.banDurationHours }),
      ends_at: vote.endsAt,
      status: 'open',
      created_at: vote.createdAt,
      purge_at: new Date(vote.endsAt + MODERATION_VOTE_RETENTION_MS),
      ballot_mode: vote.ballotMode,
      ...(vote.ballotMode === 'button' ? { ballots: {} } : {}),
      ...(locked ? { open_lock: true } : {}),
    });
  }

  public async find(
    botId: string,
    id: string,
  ): Promise<Result<ModerationVote | undefined, DatabaseError>> {
    return this.execute('find', async () => {
      const doc = await this.conn.models.ModerationVote.findOne({ _id: id, bot_id: botId })
        .lean<ModerationVoteDoc>()
        .exec();
      return doc ? moderationVoteFromDoc(doc) : undefined;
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

  public async reopenInterrupted(
    botId: string,
    processId: string,
  ): Promise<Result<number, DatabaseError>> {
    return this.execute('reopenInterrupted', async () => {
      const result = await this.conn.models.ModerationVote.updateMany(
        { bot_id: botId, status: 'judging', judged_by: { $ne: processId } },
        { $set: { status: 'open' }, $unset: { judged_by: '' } },
        { runValidators: true },
      ).exec();
      return result.modifiedCount;
    });
  }

  public async beginJudging(
    botId: string,
    id: string,
    processId: string,
  ): Promise<Result<ModerationVote | undefined, DatabaseError>> {
    return this.execute('beginJudging', async () => {
      const doc = await this.conn.models.ModerationVote.findOneAndUpdate(
        { _id: id, bot_id: botId, status: 'open' },
        { $set: { status: 'judging', judged_by: processId } },
        { returnDocument: 'after', runValidators: true },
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
          $unset: { open_lock: '' },
        },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  public async castBallot(
    botId: string,
    id: string,
    userId: string,
    choice: BallotChoice,
    now: number,
  ): Promise<Result<BallotOutcome, DatabaseError>> {
    // The user ID becomes a document path; anything but a snowflake is a programming error.
    if (!SNOWFLAKE.test(userId)) throw new TypeError('Ballot voter must be a user ID');
    return this.execute('castBallot', async () => {
      // Thread votes stored before `ballot_mode` existed always used buttons.
      const open = {
        _id: id,
        bot_id: botId,
        $or: [
          { ballot_mode: 'button' as const },
          { kind: 'thread_ban' as const, ballot_mode: { $exists: false } },
        ],
        status: 'open' as const,
        ends_at: { $gt: now },
      };
      const path = `ballots.${userId}`;
      const retracted = await this.conn.models.ModerationVote.findOneAndUpdate(
        { ...open, [path]: choice },
        { $unset: { [path]: '' } },
        { returnDocument: 'after', runValidators: true },
      )
        .lean<ModerationVoteDoc>()
        .exec();
      if (retracted) return { status: 'retracted', vote: moderationVoteFromDoc(retracted) };
      const cast = await this.conn.models.ModerationVote.findOneAndUpdate(
        open,
        { $set: { [path]: choice } },
        { returnDocument: 'after', runValidators: true },
      )
        .lean<ModerationVoteDoc>()
        .exec();
      return cast ? { status: 'cast', vote: moderationVoteFromDoc(cast) } : { status: 'closed' };
    });
  }

  public async recordPunishment(
    botId: string,
    id: string,
    mode: VotePunishMode,
    until: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute('recordPunishment', async () => {
      const result = await this.conn.models.ModerationVote.updateOne(
        { _id: id, bot_id: botId },
        { $set: { punish_mode: mode, punished_until: until } },
        { runValidators: true },
      ).exec();
      return result.matchedCount > 0;
    });
  }

  public async listPunishing(
    botId: string,
    now: number,
  ): Promise<Result<readonly ModerationVote[], DatabaseError>> {
    return this.execute('listPunishing', async () => {
      const docs = await this.conn.models.ModerationVote.find({
        bot_id: botId,
        punished_until: { $gt: now },
      })
        .lean<ModerationVoteDoc[]>()
        .exec();
      return docs.map(moderationVoteFromDoc);
    });
  }

  public async hasRecentFailure(
    botId: string,
    channelId: string,
    targetId: string,
    since: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return this.execute(
      'hasRecentFailure',
      async () =>
        (await this.conn.models.ModerationVote.exists({
          bot_id: botId,
          channel_id: channelId,
          target_id: targetId,
          kind: 'thread_ban',
          status: 'failed',
          closed_at: { $gte: since },
        }).exec()) !== null,
    );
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
