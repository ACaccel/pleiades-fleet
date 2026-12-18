import type { UpdateQuery } from 'mongoose';
import type { DatabaseError } from '../../core/errors/external-service-error';
import { err, ok, type Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { databaseErrorFrom, dbResult } from '../error-translator';
import type { ThreadModerationDoc } from '../schemas/thread-moderation.schema';

export interface ThreadClaim {
  readonly id: string;
  readonly applicant_id: string;
  readonly owner_id: string;
  readonly reason: string;
  readonly requested_at: number;
  readonly expires_at: number;
  readonly status: 'pending' | 'approved' | 'rejected' | 'delivery_failed';
  /** `admin_id` predates server reviewers; it holds each card's recipient. */
  readonly notices: readonly { admin_id: string; channel_id: string; message_id: string }[];
  /**
   * `server` once the server's claim reviewers decide; absent on claims
   * created before them, which only the bot admins who received them decide.
   */
  readonly review_scope?: 'server';
  readonly reviewed_by?: string;
  readonly reviewed_at?: number;
  readonly delivery_completed_at?: number;
}

export interface ThreadManagerAssignment {
  readonly threadId: string;
  readonly userId: string;
}

/**
 * Restriction, delegated-management and claim state of threads, one document
 * per bot and thread (unique `bot_id/thread_id`).
 *
 * Writes are single atomic updates, so no multi-document transaction is
 * needed: a claim decision and its manager grant share one conditional update
 * whose predicate includes the recipient-bound message, status and expiry;
 * multi-user changes use atomic set operations; a vote ban is one `$max` write
 * and so keeps a later end; granting management or allowing a user clears both
 * permanent and timed bans. Allowing a user in an unknown thread does not
 * create an empty document. Each ban or allow write first prunes ended timed
 * bans, skipping the prune when a concurrent vote extended one.
 */
export interface ThreadModerationRepo {
  recordMessageSource(
    botId: string,
    threadId: string,
    messageId: string,
    userId: string,
  ): Promise<Result<void, DatabaseError>>;
  findMessageSource(
    botId: string,
    threadId: string,
    messageId: string,
  ): Promise<Result<string | undefined, DatabaseError>>;
  isManager(
    botId: string,
    threadId: string,
    userId: string,
  ): Promise<Result<boolean, DatabaseError>>;
  listManagers(botId: string, threadId: string): Promise<Result<readonly string[], DatabaseError>>;
  listGuildManagers(
    botId: string,
  ): Promise<Result<readonly ThreadManagerAssignment[], DatabaseError>>;
  setManager(
    botId: string,
    threadId: string,
    userId: string,
    actorId: string,
    granted: boolean,
    now: number,
  ): Promise<Result<void, DatabaseError>>;
  createClaim(
    botId: string,
    threadId: string,
    claim: ThreadClaim,
  ): Promise<Result<'created' | 'duplicate' | 'cooldown', DatabaseError>>;
  findClaim(
    botId: string,
    threadId: string,
    claimId: string,
  ): Promise<Result<ThreadClaim | undefined, DatabaseError>>;
  bindClaimNotices(
    botId: string,
    threadId: string,
    claimId: string,
    notices: ThreadClaim['notices'],
  ): Promise<Result<boolean, DatabaseError>>;
  completeClaimDelivery(
    botId: string,
    threadId: string,
    claimId: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>>;
  failClaimDelivery(
    botId: string,
    threadId: string,
    claimId: string,
  ): Promise<Result<boolean, DatabaseError>>;
  decideClaim(
    botId: string,
    threadId: string,
    claimId: string,
    reviewerId: string,
    channelId: string,
    messageId: string,
    approved: boolean,
    now: number,
  ): Promise<Result<boolean, DatabaseError>>;
  /** Bans in force at `now`: permanent ones first, then unexpired timed ones. */
  listBlocked(
    botId: string,
    threadId: string,
    now: number,
  ): Promise<Result<readonly ThreadBlock[], DatabaseError>>;
  /** Whether a permanent or unexpired timed ban applies; managers are never blocked. */
  isBlocked(
    botId: string,
    threadId: string,
    userId: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>>;
  /**
   * Atomically add or remove permanent bans for all users, preserving
   * concurrent changes to other users. Both directions clear the users'
   * timed bans, and expired timed bans of anyone are pruned.
   */
  setBlocked(
    botId: string,
    threadId: string,
    userIds: readonly string[],
    blocked: boolean,
    now: number,
    managerActorId?: string,
  ): Promise<Result<void, DatabaseError>>;
  /**
   * Atomically ban all users until `until`, replacing each one's existing
   * ban, permanent or timed, with this end. Authorization and target
   * protection follow {@link ThreadModerationRepo.setBlocked}.
   */
  setBlockedUntil(
    botId: string,
    threadId: string,
    userIds: readonly string[],
    until: number,
    now: number,
    managerActorId?: string,
  ): Promise<Result<void, DatabaseError>>;
  /**
   * Ban `userId` until `until`, keeping a later existing end. A permanent ban
   * stays permanent. Fails when the user is a manager. Returns the ban's
   * effective end, or `'permanent'`.
   */
  blockUntil(
    botId: string,
    threadId: string,
    userId: string,
    until: number,
    now: number,
  ): Promise<Result<number | 'permanent', DatabaseError>>;
}

/** A ban in force; `until` is absent for a permanent ban. */
export interface ThreadBlock {
  readonly userId: string;
  readonly until?: number;
}

/** User IDs become document paths in `blocked_until`; only snowflakes may. */
const SNOWFLAKE = /^\d+$/;

const timedPath = (userId: string): string => `blocked_until.${userId}`;

/** `$unset` entries clearing the timed bans of `userIds` that can have one. */
const clearTimed = (userIds: readonly string[]): Record<string, ''> =>
  Object.fromEntries(
    userIds.filter((id) => SNOWFLAKE.test(id)).map((id) => [timedPath(id), ''] as const),
  );

const timedEntries = (value: unknown): [string, number][] =>
  value !== null && typeof value === 'object'
    ? Object.entries(value).filter(
        (entry): entry is [string, number] =>
          SNOWFLAKE.test(entry[0]) && typeof entry[1] === 'number',
      )
    : [];

export class MongoThreadModerationRepo implements ThreadModerationRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async listBlocked(
    botId: string,
    threadId: string,
    now: number,
  ): Promise<Result<readonly ThreadBlock[], DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoThreadModerationRepo.listBlocked',
        input: { botId, threadId },
      },
      async () => {
        const doc = await this.conn.models.ThreadModeration.findOne({
          bot_id: botId,
          thread_id: threadId,
        })
          .select({ blocked_user_ids: 1, blocked_until: 1, _id: 0 })
          .lean()
          .exec();
        const permanent = doc?.blocked_user_ids ?? [];
        const timed = timedEntries(doc?.blocked_until)
          .filter(([userId, until]) => until > now && !permanent.includes(userId))
          .sort(([, a], [, b]) => a - b)
          .map(([userId, until]) => ({ userId, until }));
        return [...permanent.map((userId) => ({ userId })), ...timed];
      },
    );
  }

  public async isBlocked(
    botId: string,
    threadId: string,
    userId: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoThreadModerationRepo.isBlocked',
        input: { botId, threadId, userId },
      },
      async () => {
        const match = await this.conn.models.ThreadModeration.exists({
          bot_id: botId,
          thread_id: threadId,
          manager_ids: { $ne: userId },
          $or: [
            { blocked_user_ids: userId },
            // Only snowflakes can hold a timed ban; see `blockUntil`.
            ...(SNOWFLAKE.test(userId) ? [{ [timedPath(userId)]: { $gt: now } }] : []),
          ],
        }).exec();
        return match !== null;
      },
    );
  }

  public async setBlocked(
    botId: string,
    threadId: string,
    userIds: readonly string[],
    blocked: boolean,
    now: number,
    managerActorId?: string,
  ): Promise<Result<void, DatabaseError>> {
    const timed = clearTimed(userIds);
    return this.writeBlocks(
      { name: 'setBlocked', botId, threadId, userIds, blocked, now, managerActorId },
      {
        ...(blocked
          ? { $addToSet: { blocked_user_ids: { $each: [...userIds] } } }
          : { $pull: { blocked_user_ids: { $in: [...userIds] } } }),
        ...(Object.keys(timed).length > 0 ? { $unset: timed } : {}),
      },
    );
  }

  public async setBlockedUntil(
    botId: string,
    threadId: string,
    userIds: readonly string[],
    until: number,
    now: number,
    managerActorId?: string,
  ): Promise<Result<void, DatabaseError>> {
    // User IDs become document paths; anything but a snowflake is a programming error.
    if (!userIds.every((userId) => SNOWFLAKE.test(userId)))
      throw new TypeError('Timed ban target must be a user ID');
    if (!Number.isFinite(until) || until <= now)
      throw new RangeError('Timed ban must end after now');
    return this.writeBlocks(
      { name: 'setBlockedUntil', botId, threadId, userIds, blocked: true, now, managerActorId },
      {
        $pull: { blocked_user_ids: { $in: [...userIds] } },
        $set: Object.fromEntries(userIds.map((userId) => [timedPath(userId), until] as const)),
      },
    );
  }

  /**
   * Apply one ban or allow `update` for `userIds`. A ban refuses protected
   * targets; a delegated manager's write also requires their grant to still
   * stand. Only an owner's or admin's ban may create the thread's document.
   */
  private async writeBlocks(
    {
      name,
      botId,
      threadId,
      userIds,
      blocked,
      now,
      managerActorId,
    }: {
      readonly name: string;
      readonly botId: string;
      readonly threadId: string;
      readonly userIds: readonly string[];
      readonly blocked: boolean;
      readonly now: number;
      readonly managerActorId: string | undefined;
    },
    update: UpdateQuery<ThreadModerationDoc>,
  ): Promise<Result<void, DatabaseError>> {
    if (userIds.length === 0) return ok(undefined);
    const filter = {
      bot_id: botId,
      thread_id: threadId,
      ...(managerActorId !== undefined
        ? {
            $and: [
              { manager_ids: managerActorId },
              ...(blocked ? [{ manager_ids: { $nin: [...userIds] } }] : []),
            ],
          }
        : blocked
          ? { manager_ids: { $nin: [...userIds] } }
          : {}),
    };
    const write = async (upsert: boolean): Promise<void> => {
      const result = await this.conn.models.ThreadModeration.updateOne(filter, update, {
        upsert,
        runValidators: true,
      }).exec();
      if (
        (blocked || managerActorId !== undefined) &&
        result.matchedCount === 0 &&
        result.upsertedCount === 0
      ) {
        throw new Error('Thread manager authorization or target protection changed');
      }
    };
    const operation = `MongoThreadModerationRepo.${name}`;
    try {
      await this.pruneExpiredBlocks(botId, threadId, now);
      await write(blocked && managerActorId === undefined);
      return ok(undefined);
    } catch (raw: unknown) {
      const failure = databaseErrorFrom(raw, { operation, input: { botId, threadId, blocked } });
      if (!blocked || failure.code !== 'DATABASE_DUPLICATE_KEY') return err(failure);
      // Concurrent first bans can race to insert. Documents are retained
      // when unblocked, so the winner is available for a non-upsert retry.
      return dbResult(
        { operation: `${operation}.retry`, input: { botId, threadId, blocked } },
        async () => {
          await write(false);
          return undefined;
        },
      );
    }
  }

  public async blockUntil(
    botId: string,
    threadId: string,
    userId: string,
    until: number,
    now: number,
  ): Promise<Result<number | 'permanent', DatabaseError>> {
    // The user ID becomes a document path; anything but a snowflake is a programming error.
    if (!SNOWFLAKE.test(userId)) throw new TypeError('Timed ban target must be a user ID');
    if (!Number.isFinite(until) || until <= now)
      throw new RangeError('Timed ban must end after now');
    const key = { bot_id: botId, thread_id: threadId };
    const write = async (upsert: boolean): Promise<number | undefined> => {
      const doc = await this.conn.models.ThreadModeration.findOneAndUpdate(
        { ...key, manager_ids: { $ne: userId }, blocked_user_ids: { $ne: userId } },
        { $max: { [timedPath(userId)]: until } },
        { upsert, returnDocument: 'after', runValidators: true, projection: { blocked_until: 1 } },
      )
        .lean()
        .exec();
      return timedEntries(doc?.blocked_until).find(([id]) => id === userId)?.[1];
    };
    return dbResult(
      {
        operation: 'MongoThreadModerationRepo.blockUntil',
        input: { botId, threadId },
      },
      async () => {
        await this.pruneExpiredBlocks(botId, threadId, now);
        let end: number | undefined;
        try {
          end = await write(true);
        } catch (raw: unknown) {
          // A permanent ban, a manager, or a concurrent first insert blocks the
          // upsert; the existing document decides which.
          if (
            databaseErrorFrom(raw, { operation: 'MongoThreadModerationRepo.blockUntil' }).code !==
            'DATABASE_DUPLICATE_KEY'
          )
            throw raw;
          end = await write(false);
        }
        if (end !== undefined) return end;
        const permanent = await this.conn.models.ThreadModeration.exists({
          ...key,
          manager_ids: { $ne: userId },
          blocked_user_ids: userId,
        }).exec();
        if (permanent === null) throw new Error('Thread ban target protection changed');
        return 'permanent';
      },
    );
  }

  /**
   * Remove timed bans that ended by `now`. The removal is skipped when any of
   * them was extended concurrently; the next write prunes again.
   */
  private async pruneExpiredBlocks(botId: string, threadId: string, now: number): Promise<void> {
    const key = { bot_id: botId, thread_id: threadId };
    const doc = await this.conn.models.ThreadModeration.findOne(key)
      .select({ blocked_until: 1, _id: 0 })
      .lean()
      .exec();
    const expired = timedEntries(doc?.blocked_until)
      .filter(([, until]) => until <= now)
      .map(([userId]) => userId);
    if (expired.length === 0) return;
    await this.conn.models.ThreadModeration.updateOne(
      { ...key, $and: expired.map((userId) => ({ [timedPath(userId)]: { $lte: now } })) },
      { $unset: clearTimed(expired) },
      { runValidators: true },
    ).exec();
  }

  private async ensureThread(botId: string, threadId: string): Promise<void> {
    try {
      await this.conn.models.ThreadModeration.updateOne(
        { bot_id: botId, thread_id: threadId },
        { $setOnInsert: { bot_id: botId, thread_id: threadId } },
        { upsert: true, runValidators: true },
      ).exec();
    } catch (raw: unknown) {
      // The unique key's winner created the document; subsequent writes use CAS.
      if (
        databaseErrorFrom(raw, { operation: 'MongoThreadModerationRepo.ensureThread' }).code !==
        'DATABASE_DUPLICATE_KEY'
      )
        throw raw;
    }
  }

  public async isManager(
    botId: string,
    threadId: string,
    userId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      'MongoThreadModerationRepo.isManager',
      async () =>
        (await this.conn.models.ThreadModeration.exists({
          bot_id: botId,
          thread_id: threadId,
          manager_ids: userId,
        }).exec()) !== null,
    );
  }

  public async listManagers(
    botId: string,
    threadId: string,
  ): Promise<Result<readonly string[], DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.listManagers', async () => {
      const doc = await this.conn.models.ThreadModeration.findOne({
        bot_id: botId,
        thread_id: threadId,
      })
        .select({ manager_ids: 1 })
        .lean()
        .exec();
      return doc?.manager_ids ?? [];
    });
  }

  public async listGuildManagers(
    botId: string,
  ): Promise<Result<readonly ThreadManagerAssignment[], DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.listGuildManagers', async () => {
      const docs = await this.conn.models.ThreadModeration.find({
        bot_id: botId,
        'manager_ids.0': { $exists: true },
      })
        .select({ thread_id: 1, manager_ids: 1, _id: 0 })
        .lean()
        .exec();
      return docs.flatMap((doc) =>
        doc.manager_ids.map((userId) => ({ threadId: doc.thread_id, userId })),
      );
    });
  }

  public async setManager(
    botId: string,
    threadId: string,
    userId: string,
    actorId: string,
    granted: boolean,
    now: number,
  ): Promise<Result<void, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.setManager', async () => {
      await this.ensureThread(botId, threadId);
      if (!granted) {
        // Older restriction documents predate claims; array filters require the path.
        await this.conn.models.ThreadModeration.updateOne(
          { bot_id: botId, thread_id: threadId, claims: { $exists: false } },
          { $set: { claims: [] } },
          { runValidators: true },
        ).exec();
      }
      await this.conn.models.ThreadModeration.updateOne(
        { bot_id: botId, thread_id: threadId },
        {
          ...(granted
            ? {
                $addToSet: { manager_ids: userId },
                $pull: { blocked_user_ids: userId },
                ...(SNOWFLAKE.test(userId) ? { $unset: clearTimed([userId]) } : {}),
              }
            : {
                $pull: { manager_ids: userId },
                $set: {
                  'claims.$[pending].status': 'rejected',
                  'claims.$[pending].reviewed_by': actorId,
                  'claims.$[pending].reviewed_at': now,
                },
              }),
          $push: {
            management_log: {
              actor_id: actorId,
              user_id: userId,
              action: granted ? 'grant' : 'revoke',
              at: now,
            },
          },
        },
        {
          runValidators: true,
          ...(!granted
            ? { arrayFilters: [{ 'pending.applicant_id': userId, 'pending.status': 'pending' }] }
            : {}),
        },
      ).exec();
    });
  }

  public async createClaim(
    botId: string,
    threadId: string,
    claim: ThreadClaim,
  ): Promise<Result<'created' | 'duplicate' | 'cooldown', DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.createClaim', async () => {
      if (
        claim.status !== 'pending' ||
        claim.notices.length !== 0 ||
        claim.delivery_completed_at !== undefined
      )
        throw new Error('New claims must be pending without notices');
      await this.ensureThread(botId, threadId);
      // Interrupted deliveries have a short lease so applicants can recover after a restart.
      const abandoned = {
        applicant_id: claim.applicant_id,
        status: 'pending',
        requested_at: { $lte: claim.requested_at - 5 * 60_000 },
        delivery_completed_at: null,
      };
      await this.conn.models.ThreadModeration.updateOne(
        { bot_id: botId, thread_id: threadId, claims: { $elemMatch: abandoned } },
        { $set: { 'claims.$[abandoned].status': 'delivery_failed' } },
        {
          runValidators: true,
          arrayFilters: [
            {
              'abandoned.applicant_id': abandoned.applicant_id,
              'abandoned.status': abandoned.status,
              'abandoned.requested_at': abandoned.requested_at,
              'abandoned.delivery_completed_at': null,
            },
          ],
        },
      ).exec();
      const pending = {
        applicant_id: claim.applicant_id,
        status: 'pending',
        expires_at: { $gt: claim.requested_at },
      };
      const result = await this.conn.models.ThreadModeration.updateOne(
        {
          bot_id: botId,
          thread_id: threadId,
          $nor: [
            { claims: { $elemMatch: pending } },
            {
              claims: {
                $elemMatch: {
                  applicant_id: claim.applicant_id,
                  requested_at: { $gt: claim.requested_at - 60_000 },
                },
              },
            },
            { 'claims.id': claim.id },
          ],
        },
        { $push: { claims: claim } },
        { runValidators: true },
      ).exec();
      if (result.modifiedCount > 0) return 'created';
      const duplicate = await this.conn.models.ThreadModeration.exists({
        bot_id: botId,
        thread_id: threadId,
        $or: [{ claims: { $elemMatch: pending } }, { 'claims.id': claim.id }],
      }).exec();
      return duplicate ? 'duplicate' : 'cooldown';
    });
  }

  public async findClaim(
    botId: string,
    threadId: string,
    claimId: string,
  ): Promise<Result<ThreadClaim | undefined, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.findClaim', async () => {
      const doc = await this.conn.models.ThreadModeration.findOne({
        bot_id: botId,
        thread_id: threadId,
        'claims.id': claimId,
      })
        .select({ claims: { $elemMatch: { id: claimId } } })
        .lean()
        .exec();
      const claim = doc?.claims[0];
      if (!claim) return undefined;
      return {
        id: claim.id,
        applicant_id: claim.applicant_id,
        owner_id: claim.owner_id,
        reason: claim.reason,
        requested_at: claim.requested_at,
        expires_at: claim.expires_at,
        status: claim.status,
        notices: claim.notices,
        ...(claim.review_scope === 'server' ? { review_scope: 'server' as const } : {}),
        ...(typeof claim.reviewed_by === 'string' ? { reviewed_by: claim.reviewed_by } : {}),
        ...(typeof claim.reviewed_at === 'number' ? { reviewed_at: claim.reviewed_at } : {}),
        ...(typeof claim.delivery_completed_at === 'number'
          ? { delivery_completed_at: claim.delivery_completed_at }
          : {}),
      };
    });
  }

  public async bindClaimNotices(
    botId: string,
    threadId: string,
    claimId: string,
    notices: ThreadClaim['notices'],
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.bindClaimNotices', async () => {
      if (notices.length === 0) return false;
      const result = await this.conn.models.ThreadModeration.updateOne(
        {
          bot_id: botId,
          thread_id: threadId,
          claims: { $elemMatch: { id: claimId, status: 'pending', notices: { $size: 0 } } },
        },
        { $set: { 'claims.$.notices': notices } },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  public async completeClaimDelivery(
    botId: string,
    threadId: string,
    claimId: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.completeClaimDelivery', async () => {
      if (!Number.isFinite(now) || now <= 0) return false;
      const result = await this.conn.models.ThreadModeration.updateOne(
        {
          bot_id: botId,
          thread_id: threadId,
          claims: {
            $elemMatch: {
              id: claimId,
              status: 'pending',
              'notices.0': { $exists: true },
              delivery_completed_at: null,
              requested_at: { $gt: now - 5 * 60_000 },
              expires_at: { $gt: now },
            },
          },
        },
        { $set: { 'claims.$.delivery_completed_at': now } },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  public async failClaimDelivery(
    botId: string,
    threadId: string,
    claimId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.failClaimDelivery', async () => {
      const result = await this.conn.models.ThreadModeration.updateOne(
        {
          bot_id: botId,
          thread_id: threadId,
          claims: { $elemMatch: { id: claimId, status: 'pending' } },
        },
        { $set: { 'claims.$.status': 'delivery_failed' } },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  public async decideClaim(
    botId: string,
    threadId: string,
    claimId: string,
    reviewerId: string,
    channelId: string,
    messageId: string,
    approved: boolean,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.decideClaim', async () => {
      const doc = await this.conn.models.ThreadModeration.findOne({
        bot_id: botId,
        thread_id: threadId,
        'claims.id': claimId,
      })
        .select({ claims: { $elemMatch: { id: claimId } } })
        .lean()
        .exec();
      const claim = doc?.claims[0];
      if (!claim) return false;
      const result = await this.conn.models.ThreadModeration.updateOne(
        {
          bot_id: botId,
          thread_id: threadId,
          claims: {
            $elemMatch: {
              id: claimId,
              status: 'pending',
              expires_at: { $gt: now },
              delivery_completed_at: { $type: 'number', $gt: 0 },
              notices: {
                $elemMatch: { admin_id: reviewerId, channel_id: channelId, message_id: messageId },
              },
            },
          },
        },
        {
          $set: {
            'claims.$.status': approved ? 'approved' : 'rejected',
            'claims.$.reviewed_by': reviewerId,
            'claims.$.reviewed_at': now,
          },
          ...(approved
            ? {
                $addToSet: { manager_ids: claim.applicant_id },
                $pull: { blocked_user_ids: claim.applicant_id },
                ...(SNOWFLAKE.test(claim.applicant_id)
                  ? { $unset: clearTimed([claim.applicant_id]) }
                  : {}),
              }
            : {}),
          $push: {
            management_log: {
              actor_id: reviewerId,
              user_id: claim.applicant_id,
              action: approved ? 'approve' : 'reject',
              at: now,
              claim_id: claimId,
            },
          },
        },
        { runValidators: true },
      ).exec();
      return result.modifiedCount > 0;
    });
  }

  public async recordMessageSource(
    botId: string,
    threadId: string,
    messageId: string,
    userId: string,
  ): Promise<Result<void, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.recordMessageSource', async () => {
      const key = { bot_id: botId, thread_id: threadId, message_id: messageId };
      try {
        await this.conn.models.ThreadMessageSource.updateOne(
          { ...key, user_id: userId },
          {
            $setOnInsert: {
              ...key,
              user_id: userId,
              expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
            },
          },
          { upsert: true, runValidators: true },
        ).exec();
      } catch (raw: unknown) {
        if (
          databaseErrorFrom(raw, { operation: 'MongoThreadModerationRepo.recordMessageSource' })
            .code !== 'DATABASE_DUPLICATE_KEY'
        )
          throw raw;
        // A concurrent first insert may win; attribution is immutable even after expiry.
        const stored = await this.conn.models.ThreadMessageSource.findOne(key)
          .select({ user_id: 1 })
          .lean()
          .exec();
        if (stored?.user_id !== userId)
          throw new Error('Message source attribution cannot be overwritten', { cause: raw });
      }
    });
  }

  public async findMessageSource(
    botId: string,
    threadId: string,
    messageId: string,
  ): Promise<Result<string | undefined, DatabaseError>> {
    return dbResult('MongoThreadModerationRepo.findMessageSource', async () => {
      const doc = await this.conn.models.ThreadMessageSource.findOne({
        bot_id: botId,
        thread_id: threadId,
        message_id: messageId,
        expires_at: { $gt: new Date() },
      })
        .select({ user_id: 1 })
        .lean()
        .exec();
      return doc?.user_id;
    });
  }
}
