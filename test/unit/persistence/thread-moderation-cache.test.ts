import { describe, expect, it, vi } from 'vitest';

import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import { err, ok } from '../../../src/core/result';
import { CachedThreadModerationRepo } from '../../../src/persistence/repositories/thread-moderation-cache';
import type { ThreadModerationRepo } from '../../../src/persistence/repositories/thread-moderation.repo';

const innerRepo = () => {
  const blocked = new Set<string>();
  const inner = {
    isBlocked: vi.fn(async (_bot: string, thread: string, user: string) =>
      ok(blocked.has(`${thread}:${user}`)),
    ),
    setBlocked: vi.fn(
      async (_bot: string, thread: string, users: readonly string[], on: boolean) => {
        for (const user of users) {
          if (on) blocked.add(`${thread}:${user}`);
          else blocked.delete(`${thread}:${user}`);
        }
        return ok(undefined);
      },
    ),
    setBlockedUntil: vi.fn(async (_bot: string, thread: string, users: readonly string[]) => {
      for (const user of users) blocked.add(`${thread}:${user}`);
      return ok(undefined);
    }),
    blockUntil: vi.fn(async (_bot: string, thread: string, user: string, until: number) => {
      blocked.add(`${thread}:${user}`);
      return ok(until);
    }),
    setManager: vi.fn(async () => ok(undefined)),
    decideClaim: vi.fn(async () => ok(true)),
    listBlocked: vi.fn(async () => ok([])),
    recordMessageSource: vi.fn(async () => ok(undefined)),
    findMessageSource: vi.fn(async () => ok('source')),
    isManager: vi.fn(async () => ok(false)),
    listManagers: vi.fn(async () => ok([])),
    listGuildManagers: vi.fn(async () => ok([])),
    createClaim: vi.fn(async () => ok('created' as const)),
    findClaim: vi.fn(async () => ok(undefined)),
    bindClaimNotices: vi.fn(async () => ok(true)),
    completeClaimDelivery: vi.fn(async () => ok(true)),
    failClaimDelivery: vi.fn(async () => ok(true)),
  };
  return { inner, blocked };
};

describe('CachedThreadModerationRepo', () => {
  it('answers repeated "not blocked" checks from memory until the TTL passes', async () => {
    const { inner } = innerRepo();
    let now = 0;
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo, {
      ttlMs: 1000,
      now: () => now,
    });
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(false));
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(false));
    expect(inner.isBlocked).toHaveBeenCalledTimes(1);
    now = 1000;
    await repo.isBlocked('bot', 't', 'u', 0);
    expect(inner.isBlocked).toHaveBeenCalledTimes(2);
  });

  it('never caches a ban, so a timed ban ends on time', async () => {
    const { inner, blocked } = innerRepo();
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo);
    blocked.add('t:u');
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(true));
    blocked.delete('t:u');
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(false));
    expect(inner.isBlocked).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['setBlocked', (repo: ThreadModerationRepo) => repo.setBlocked('bot', 't', ['u'], true, 0)],
    [
      'setBlockedUntil',
      (repo: ThreadModerationRepo) => repo.setBlockedUntil('bot', 't', ['u'], 10, 0),
    ],
    ['blockUntil', (repo: ThreadModerationRepo) => repo.blockUntil('bot', 't', 'u', 10, 0)],
  ] as const)('sees its own %s on the next check', async (_name, write) => {
    const { inner } = innerRepo();
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo);
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(false));
    await write(repo);
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(true));
  });

  it('drops the thread on manager and claim decisions but keeps other threads cached', async () => {
    const { inner } = innerRepo();
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo);
    await repo.isBlocked('bot', 't', 'u', 0);
    await repo.isBlocked('bot', 'other', 'u', 0);
    await repo.setManager('bot', 't', 'u', 'admin', false, 0);
    await repo.decideClaim('bot', 't', 'claim', 'reviewer', 'c', 'm', true, 0);
    await repo.isBlocked('bot', 't', 'u', 0);
    await repo.isBlocked('bot', 'other', 'u', 0);
    expect(inner.isBlocked).toHaveBeenCalledTimes(3);
  });

  it('does not cache an answer read while a write to the thread was in flight', async () => {
    const { inner } = innerRepo();
    let release: () => void = () => {};
    inner.isBlocked.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(ok(false)))),
    );
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo);
    const stale = repo.isBlocked('bot', 't', 'u', 0);
    await repo.setBlocked('bot', 't', ['u'], true, 0);
    release();
    expect(await stale).toEqual(ok(false));
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toEqual(ok(true));
  });

  it('passes failures through uncached and starts over when full', async () => {
    const { inner } = innerRepo();
    const failure = err(databaseErrorFrom(new Error('offline'), { operation: 'test' }));
    inner.isBlocked.mockResolvedValueOnce(failure as never);
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo, {
      maxEntries: 1,
    });
    expect(await repo.isBlocked('bot', 't', 'u', 0)).toBe(failure);
    await repo.isBlocked('bot', 't', 'u', 0);
    await repo.isBlocked('bot', 't', 'v', 0);
    await repo.isBlocked('bot', 't', 'u', 0);
    expect(inner.isBlocked).toHaveBeenCalledTimes(4);
  });

  it('delegates every other method unchanged', async () => {
    const { inner } = innerRepo();
    const repo = new CachedThreadModerationRepo(inner as unknown as ThreadModerationRepo);
    expect(await repo.findMessageSource('bot', 't', 'm')).toEqual(ok('source'));
    await repo.recordMessageSource('bot', 't', 'm', 'u');
    await repo.isManager('bot', 't', 'u');
    await repo.listManagers('bot', 't');
    await repo.listGuildManagers('bot');
    await repo.listBlocked('bot', 't', 0);
    await repo.createClaim('bot', 't', {} as never);
    await repo.findClaim('bot', 't', 'c');
    await repo.bindClaimNotices('bot', 't', 'c', [] as never);
    await repo.completeClaimDelivery('bot', 't', 'c', 0);
    await repo.failClaimDelivery('bot', 't', 'c');
    for (const method of [
      'recordMessageSource',
      'isManager',
      'listManagers',
      'listGuildManagers',
      'listBlocked',
      'createClaim',
      'findClaim',
      'bindClaimNotices',
      'completeClaimDelivery',
      'failClaimDelivery',
    ] as const)
      expect(inner[method]).toHaveBeenCalledOnce();
  });
});
