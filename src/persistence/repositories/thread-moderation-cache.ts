/**
 * Process-local cache of "not blocked" answers for thread moderation.
 *
 * Every message in a moderated thread awaits `isBlocked` before plugins see
 * it, and nearly every answer is "not blocked". This decorator keeps those
 * negative answers per bot, thread and user for up to {@link DEFAULT_TTL_MS},
 * and drops a thread's entries whenever a ban or manager change goes through
 * it (write-through), so this process sees its own writes at once and another
 * process sharing the bot ID sees them within the TTL. Positive answers are
 * never cached, so a timed ban ends exactly on time.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import { ok, type Result } from '../../core/result';
import type { ThreadModerationRepo } from './thread-moderation.repo';

const DEFAULT_TTL_MS = 60_000;
/** Above this many cached answers the cache starts over. */
const DEFAULT_MAX_ENTRIES = 10_000;

export interface ThreadBlockCacheOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

const threadKey = (botId: string, threadId: string): string => `${botId}\u0000${threadId}`;

export class CachedThreadModerationRepo implements ThreadModerationRepo {
  /** Thread key → user → time the negative answer expires. */
  private readonly negatives = new Map<string, Map<string, number>>();
  /** Bumped by every write, so a read that raced a write is not cached. */
  private readonly generations = new Map<string, number>();
  private entries = 0;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  public constructor(
    private readonly inner: ThreadModerationRepo,
    options: ThreadBlockCacheOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  public async isBlocked(
    botId: string,
    threadId: string,
    userId: string,
    now: number,
  ): Promise<Result<boolean, DatabaseError>> {
    const key = threadKey(botId, threadId);
    const expires = this.negatives.get(key)?.get(userId);
    if (expires !== undefined && expires > this.now()) return ok(false);
    const generation = this.generations.get(key) ?? 0;
    const result = await this.inner.isBlocked(botId, threadId, userId, now);
    if (result.ok && !result.value && (this.generations.get(key) ?? 0) === generation) {
      this.remember(key, userId);
    }
    return result;
  }

  public setBlocked(
    ...args: Parameters<ThreadModerationRepo['setBlocked']>
  ): ReturnType<ThreadModerationRepo['setBlocked']> {
    return this.writing(args[0], args[1], () => this.inner.setBlocked(...args));
  }

  public setBlockedUntil(
    ...args: Parameters<ThreadModerationRepo['setBlockedUntil']>
  ): ReturnType<ThreadModerationRepo['setBlockedUntil']> {
    return this.writing(args[0], args[1], () => this.inner.setBlockedUntil(...args));
  }

  public blockUntil(
    ...args: Parameters<ThreadModerationRepo['blockUntil']>
  ): ReturnType<ThreadModerationRepo['blockUntil']> {
    return this.writing(args[0], args[1], () => this.inner.blockUntil(...args));
  }

  /** Managers are never blocked, so revoking one can block them again. */
  public setManager(
    ...args: Parameters<ThreadModerationRepo['setManager']>
  ): ReturnType<ThreadModerationRepo['setManager']> {
    return this.writing(args[0], args[1], () => this.inner.setManager(...args));
  }

  /** An approved claim grants a manager role. */
  public decideClaim(
    ...args: Parameters<ThreadModerationRepo['decideClaim']>
  ): ReturnType<ThreadModerationRepo['decideClaim']> {
    return this.writing(args[0], args[1], () => this.inner.decideClaim(...args));
  }

  public recordMessageSource(
    ...args: Parameters<ThreadModerationRepo['recordMessageSource']>
  ): ReturnType<ThreadModerationRepo['recordMessageSource']> {
    return this.inner.recordMessageSource(...args);
  }

  public findMessageSource(
    ...args: Parameters<ThreadModerationRepo['findMessageSource']>
  ): ReturnType<ThreadModerationRepo['findMessageSource']> {
    return this.inner.findMessageSource(...args);
  }

  public isManager(
    ...args: Parameters<ThreadModerationRepo['isManager']>
  ): ReturnType<ThreadModerationRepo['isManager']> {
    return this.inner.isManager(...args);
  }

  public listManagers(
    ...args: Parameters<ThreadModerationRepo['listManagers']>
  ): ReturnType<ThreadModerationRepo['listManagers']> {
    return this.inner.listManagers(...args);
  }

  public listGuildManagers(
    ...args: Parameters<ThreadModerationRepo['listGuildManagers']>
  ): ReturnType<ThreadModerationRepo['listGuildManagers']> {
    return this.inner.listGuildManagers(...args);
  }

  public createClaim(
    ...args: Parameters<ThreadModerationRepo['createClaim']>
  ): ReturnType<ThreadModerationRepo['createClaim']> {
    return this.inner.createClaim(...args);
  }

  public findClaim(
    ...args: Parameters<ThreadModerationRepo['findClaim']>
  ): ReturnType<ThreadModerationRepo['findClaim']> {
    return this.inner.findClaim(...args);
  }

  public bindClaimNotices(
    ...args: Parameters<ThreadModerationRepo['bindClaimNotices']>
  ): ReturnType<ThreadModerationRepo['bindClaimNotices']> {
    return this.inner.bindClaimNotices(...args);
  }

  public completeClaimDelivery(
    ...args: Parameters<ThreadModerationRepo['completeClaimDelivery']>
  ): ReturnType<ThreadModerationRepo['completeClaimDelivery']> {
    return this.inner.completeClaimDelivery(...args);
  }

  public failClaimDelivery(
    ...args: Parameters<ThreadModerationRepo['failClaimDelivery']>
  ): ReturnType<ThreadModerationRepo['failClaimDelivery']> {
    return this.inner.failClaimDelivery(...args);
  }

  public listBlocked(
    ...args: Parameters<ThreadModerationRepo['listBlocked']>
  ): ReturnType<ThreadModerationRepo['listBlocked']> {
    return this.inner.listBlocked(...args);
  }

  /** Forget the thread before and after the write, whatever its outcome. */
  private async writing<T>(botId: string, threadId: string, write: () => Promise<T>): Promise<T> {
    const key = threadKey(botId, threadId);
    this.invalidate(key);
    try {
      return await write();
    } finally {
      this.invalidate(key);
    }
  }

  private invalidate(key: string): void {
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    const users = this.negatives.get(key);
    if (users === undefined) return;
    this.entries -= users.size;
    this.negatives.delete(key);
  }

  private remember(key: string, userId: string): void {
    if (this.entries >= this.maxEntries) {
      this.negatives.clear();
      this.entries = 0;
    }
    let users = this.negatives.get(key);
    if (users === undefined) {
      users = new Map();
      this.negatives.set(key, users);
    }
    if (!users.has(userId)) this.entries += 1;
    users.set(userId, this.now() + this.ttlMs);
  }
}
