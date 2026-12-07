/**
 * `OpsDigestRunRepo` — which operator digests a bot already posted, in the
 * usage hub guild's database. Built per call site from the hub's
 * connection, not through `buildRepos`, because the hub is one fixed guild.
 *
 * A run claims its period before posting and records the message after, so
 * two processes (or a scheduled run and a catch-up) never both post it; a
 * claim older than the caller's stale limit belongs to a run that died
 * before posting and can be taken over.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { OpsDigestKind } from '../schemas/ops-digest.schema';

/** One digest of one bot: `period` is the last usage day it covers. */
export interface OpsDigestRunKey {
  readonly bot: string;
  readonly kind: OpsDigestKind;
  readonly period: string;
}

export interface OpsDigestRunRepo {
  /**
   * Claim `key` at `now`. `true` when this caller may post it: the period
   * was never claimed, or its claim is older than `staleBefore` and was
   * never posted. `false` when it is posted or claimed by a live run.
   */
  claim(
    key: OpsDigestRunKey,
    now: Date,
    staleBefore: Date,
  ): Promise<Result<boolean, DatabaseError>>;
  /** Mark a claimed period posted as `messageId`. */
  markPosted(
    key: OpsDigestRunKey,
    messageId: string,
    at: Date,
  ): Promise<Result<void, DatabaseError>>;
  /** Drop an unposted claim so a later run can retry the period. */
  release(key: OpsDigestRunKey): Promise<Result<void, DatabaseError>>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const filterOf = (key: OpsDigestRunKey): Record<string, string> => {
  if (!DAY.test(key.period)) {
    throw new TypeError(`OpsDigestRunRepo: period must be YYYY-MM-DD, got ${key.period}`);
  }
  return { bot: key.bot, kind: key.kind, period: key.period };
};

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;

export class MongoOpsDigestRunRepo implements OpsDigestRunRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async claim(
    key: OpsDigestRunKey,
    now: Date,
    staleBefore: Date,
  ): Promise<Result<boolean, DatabaseError>> {
    const filter = filterOf(key);
    return dbResult('MongoOpsDigestRunRepo.claim', async () => {
      try {
        // Matches only a stale, unposted claim; otherwise the upsert inserts,
        // and an existing posted or live claim fails it on the unique index.
        await this.conn.models.OpsDigestRun.updateOne(
          { ...filter, state: 'claimed', claimed_at: { $lt: staleBefore } },
          { $set: { state: 'claimed', claimed_at: now } },
          { upsert: true },
        ).exec();
        return true;
      } catch (error: unknown) {
        if (isDuplicateKey(error)) return false;
        throw error;
      }
    });
  }

  public async markPosted(
    key: OpsDigestRunKey,
    messageId: string,
    at: Date,
  ): Promise<Result<void, DatabaseError>> {
    const filter = filterOf(key);
    return dbResult('MongoOpsDigestRunRepo.markPosted', async () => {
      await this.conn.models.OpsDigestRun.updateOne(filter, {
        $set: { state: 'posted', posted_at: at, message_id: messageId },
      }).exec();
      return undefined;
    });
  }

  public async release(key: OpsDigestRunKey): Promise<Result<void, DatabaseError>> {
    const filter = filterOf(key);
    return dbResult('MongoOpsDigestRunRepo.release', async () => {
      await this.conn.models.OpsDigestRun.deleteOne({ ...filter, state: 'claimed' }).exec();
      return undefined;
    });
  }
}
