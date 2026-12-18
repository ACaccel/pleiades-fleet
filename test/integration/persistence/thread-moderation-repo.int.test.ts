import { describe, expect, it, vi } from 'vitest';
import { asGuildId } from '../../../src/core/ids';
import type { DatabaseError } from '../../../src/core/errors';
import { unwrap, type Result } from '../../../src/core/result';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import {
  MongoThreadModerationRepo,
  type ThreadBlock,
} from '../../../src/persistence/repositories/thread-moderation.repo';
import { withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999999');

const NOW = 1_000_000;
const blockedIds = (result: Result<readonly ThreadBlock[], DatabaseError>): string[] =>
  unwrap(result).map((block) => block.userId);

describe('MongoThreadModerationRepo (integration)', () => {
  it('persists multiple restrictions across repository reconstruction and isolates bot/thread keys', async () => {
    await withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const conn = await manager.getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      unwrap(await repo.setBlocked('bot-a', 'thread-a', ['alice', 'bob', 'alice'], true, NOW));
      await manager.close(guildId);
      // Rebuild all model state while retaining the database contents.
      connection.deleteModel(/.*/);
      const restarted = new MongoThreadModerationRepo(await manager.getConnection(guildId));
      expect(unwrap(await restarted.isBlocked('bot-a', 'thread-a', 'alice', NOW))).toBe(true);
      expect(unwrap(await restarted.isBlocked('bot-a', 'thread-a', 'bob', NOW))).toBe(true);
      expect(unwrap(await restarted.isBlocked('bot-b', 'thread-a', 'alice', NOW))).toBe(false);
      expect(unwrap(await restarted.isBlocked('bot-a', 'thread-b', 'alice', NOW))).toBe(false);
      expect(unwrap(await restarted.isBlocked('bot-a', 'thread-a', 'carol', NOW))).toBe(false);
      expect(blockedIds(await restarted.listBlocked('bot-a', 'thread-a', NOW))).toEqual([
        'alice',
        'bob',
      ]);
      expect(blockedIds(await restarted.listBlocked('bot-b', 'thread-a', NOW))).toEqual([]);
      expect(blockedIds(await restarted.listBlocked('bot-a', 'thread-b', NOW))).toEqual([]);
      const stored = await conn.models.ThreadModeration.findOne().lean().exec();
      expect(stored?.blocked_user_ids).toEqual(['alice', 'bob']);
    });
  });

  it('unblocks only selected users without creating absent thread documents', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      unwrap(await repo.setBlocked('bot', 'missing', ['alice'], false, NOW));
      unwrap(await repo.setBlocked('bot', 'empty', [], true, NOW));
      expect(await conn.models.ThreadModeration.countDocuments()).toBe(0);
      unwrap(await repo.setBlocked('bot', 'thread', ['alice', 'bob', 'carol'], true, NOW));
      unwrap(await repo.setBlocked('bot', 'other', ['alice'], true, NOW));
      unwrap(await repo.setBlocked('bot', 'thread', ['alice', 'bob'], false, NOW));
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'alice', NOW))).toBe(false);
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'bob', NOW))).toBe(false);
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'carol', NOW))).toBe(true);
      expect(unwrap(await repo.isBlocked('bot', 'other', 'alice', NOW))).toBe(true);
      expect(blockedIds(await repo.listBlocked('bot', 'missing', NOW))).toEqual([]);
      expect(blockedIds(await repo.listBlocked('bot', 'thread', NOW))).toEqual(['carol']);
      expect(blockedIds(await repo.listBlocked('bot', 'other', NOW))).toEqual(['alice']);
      unwrap(await repo.setBlocked('bot', 'thread', ['carol'], false, NOW));
      expect(blockedIds(await repo.listBlocked('bot', 'thread', NOW))).toEqual([]);
    });
  });

  it('preserves concurrent bans and simultaneous changes to different users', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      const users = Array.from({ length: 12 }, (_, i) => `user-${i}`);
      const results = await Promise.all(
        users.map((user) => repo.setBlocked('bot', 'thread', [user], true, NOW)),
      );
      results.forEach(unwrap);
      expect(await conn.models.ThreadModeration.countDocuments()).toBe(1);
      const stored = await conn.models.ThreadModeration.findOne().lean().exec();
      expect(stored?.blocked_user_ids.sort()).toEqual([...users].sort());
      const concurrent = await Promise.all([
        repo.setBlocked('bot', 'thread', ['user-0', 'user-1'], false, NOW),
        repo.setBlocked('bot', 'thread', ['extra'], true, NOW),
      ]);
      concurrent.forEach(unwrap);
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'user-0', NOW))).toBe(false);
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'extra', NOW))).toBe(true);
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'user-2', NOW))).toBe(true);
    });
  });

  it('checks delegated manager authority atomically for bans and allows without upserting', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      expect((await repo.setBlocked('bot', 'missing', ['target'], true, NOW, 'manager')).ok).toBe(
        false,
      );
      expect((await repo.setBlocked('bot', 'missing', ['target'], false, NOW, 'manager')).ok).toBe(
        false,
      );
      expect(await conn.models.ThreadModeration.countDocuments()).toBe(0);
      unwrap(await repo.setManager('bot', 'thread', 'manager', 'admin', true, 1));
      unwrap(await repo.setManager('bot', 'thread', 'protected', 'admin', true, 1));
      unwrap(await repo.setBlocked('bot', 'thread', ['target'], true, NOW, 'manager'));
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'target', NOW))).toBe(true);
      expect(
        (await repo.setBlocked('bot', 'thread', ['protected', 'other'], true, NOW, 'manager')).ok,
      ).toBe(false);
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'other', NOW))).toBe(false);
      unwrap(await repo.setBlocked('bot', 'thread', ['target'], false, NOW, 'manager'));
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'target', NOW))).toBe(false);
      unwrap(await repo.setBlocked('bot', 'thread', ['target'], true, NOW));
      unwrap(await repo.setManager('bot', 'thread', 'manager', 'admin', false, 2));
      expect((await repo.setBlocked('bot', 'thread', ['other'], true, NOW, 'manager')).ok).toBe(
        false,
      );
      expect((await repo.setBlocked('bot', 'thread', ['target'], false, NOW, 'manager')).ok).toBe(
        false,
      );
      expect(blockedIds(await repo.listBlocked('bot', 'thread', NOW))).toEqual(['target']);
      // Owner/admin writes do not need a delegated-manager record.
      unwrap(await repo.setBlocked('bot', 'thread', ['target'], false, NOW));
      expect(blockedIds(await repo.listBlocked('bot', 'thread', NOW))).toEqual([]);
    });
  });

  it('retries a first-insert conflict and translates failed queries and writes into Results', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      unwrap(await repo.setBlocked('bot', 'thread', ['alice'], true, NOW));
      const update = vi.spyOn(conn.models.ThreadModeration, 'updateOne');
      update.mockImplementationOnce(() => {
        throw Object.assign(new Error('duplicate'), { code: 11000 });
      });
      unwrap(await repo.setBlocked('bot', 'thread', ['bob'], true, NOW));
      expect(unwrap(await repo.isBlocked('bot', 'thread', 'bob', NOW))).toBe(true);
      expect(update).toHaveBeenLastCalledWith(
        { bot_id: 'bot', thread_id: 'thread', manager_ids: { $nin: ['bob'] } },
        { $addToSet: { blocked_user_ids: { $each: ['bob'] } } },
        { upsert: false, runValidators: true },
      );
      update.mockImplementationOnce(() => {
        throw new Error('write unavailable');
      });
      const failedWrite = await repo.setBlocked('bot', 'thread', ['alice'], false, NOW);
      expect(failedWrite.ok).toBe(false);
      if (!failedWrite.ok) {
        expect(failedWrite.error.context.operation).toBe('MongoThreadModerationRepo.setBlocked');
      }
      update.mockImplementationOnce(() => {
        throw Object.assign(new Error('duplicate'), { code: 11000 });
      });
      update.mockImplementationOnce(() => {
        throw new Error('retry unavailable');
      });
      const failedRetry = await repo.setBlocked('bot', 'thread', ['carol'], true, NOW);
      expect(failedRetry.ok).toBe(false);
      if (!failedRetry.ok) {
        expect(failedRetry.error.context.operation).toBe(
          'MongoThreadModerationRepo.setBlocked.retry',
        );
      }
      vi.spyOn(conn.models.ThreadModeration, 'exists').mockImplementationOnce(() => {
        throw new Error('read unavailable');
      });
      vi.spyOn(conn.models.ThreadModeration, 'findOne').mockImplementationOnce(() => {
        throw new Error('list unavailable');
      });
      const failedList = await repo.listBlocked('bot', 'thread', NOW);
      expect(failedList.ok).toBe(false);
      if (!failedList.ok) {
        expect(failedList.error.context.operation).toBe('MongoThreadModerationRepo.listBlocked');
      }
      const failedRead = await repo.isBlocked('bot', 'thread', 'alice', NOW);
      expect(failedRead.ok).toBe(false);
      if (!failedRead.ok) {
        expect(failedRead.error.context.operation).toBe('MongoThreadModerationRepo.isBlocked');
      }
    });
  });
});

describe('MongoThreadModerationRepo timed bans (integration)', () => {
  const [first, second, third] = ['100000000000000001', '100000000000000002', '100000000000000003'];
  const timed = async (conn: Awaited<ReturnType<StaticConnectionManager['getConnection']>>) =>
    (await conn.models.ThreadModeration.findOne({ thread_id: 'thread' }).lean().exec())
      ?.blocked_until ?? {};

  it('blocks until the end, keeps the later end and leaves permanent bans permanent', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      expect(unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 1_000, NOW))).toBe(
        NOW + 1_000,
      );
      expect(unwrap(await repo.isBlocked('bot', 'thread', first, NOW + 999))).toBe(true);
      expect(unwrap(await repo.isBlocked('bot', 'thread', first, NOW + 1_000))).toBe(false);
      expect(unwrap(await repo.isBlocked('other-bot', 'thread', first, NOW))).toBe(false);
      expect(unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 500, NOW))).toBe(
        NOW + 1_000,
      );
      expect(unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 2_000, NOW))).toBe(
        NOW + 2_000,
      );
      unwrap(await repo.setBlocked('bot', 'thread', [second], true, NOW));
      expect(unwrap(await repo.blockUntil('bot', 'thread', second, NOW + 1_000, NOW))).toBe(
        'permanent',
      );
      expect(unwrap(await repo.listBlocked('bot', 'thread', NOW))).toEqual([
        { userId: second },
        { userId: first, until: NOW + 2_000 },
      ]);
      expect(unwrap(await repo.listBlocked('bot', 'thread', NOW + 2_000))).toEqual([
        { userId: second },
      ]);
      expect(Object.keys(await timed(conn))).toEqual([first]);
      unwrap(await repo.setManager('bot', 'thread', third, 'admin', true, NOW));
      expect((await repo.blockUntil('bot', 'thread', third, NOW + 1_000, NOW)).ok).toBe(false);
      expect(unwrap(await repo.isBlocked('bot', 'thread', third, NOW))).toBe(false);
      await expect(repo.blockUntil('bot', 'thread', 'alice', NOW + 1, NOW)).rejects.toThrow(
        TypeError,
      );
      await expect(repo.blockUntil('bot', 'thread', first, NOW, NOW)).rejects.toThrow(RangeError);
    });
  });

  it('bans several members until an end, replacing permanent and timed bans', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      unwrap(await repo.setBlocked('bot', 'thread', [first], true, NOW));
      unwrap(await repo.blockUntil('bot', 'thread', second, NOW + 9_000, NOW));
      unwrap(await repo.setBlockedUntil('bot', 'thread', [first, second], NOW + 1_000, NOW));
      const blocks = unwrap(await repo.listBlocked('bot', 'thread', NOW));
      expect(blocks).toHaveLength(2);
      expect(blocks).toEqual(
        expect.arrayContaining([
          { userId: first, until: NOW + 1_000 },
          { userId: second, until: NOW + 1_000 },
        ]),
      );
      expect(unwrap(await repo.isBlocked('bot', 'thread', first, NOW + 1_000))).toBe(false);
      unwrap(await repo.setBlockedUntil('bot', 'thread', [], NOW + 1_000, NOW));
      // A permanent ban afterwards takes the timed one's place.
      unwrap(await repo.setBlocked('bot', 'thread', [first], true, NOW));
      expect(await timed(conn)).toEqual({ [second]: NOW + 1_000 });
      await expect(
        repo.setBlockedUntil('bot', 'thread', [first, 'alice'], NOW + 1, NOW),
      ).rejects.toThrow(TypeError);
      await expect(repo.setBlockedUntil('bot', 'thread', [first], NOW, NOW)).rejects.toThrow(
        RangeError,
      );
    });
  });

  it('holds timed bans to the manager grant and target protection', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      // Without a document there is no grant to act under.
      expect(
        (await repo.setBlockedUntil('bot', 'thread', [first], NOW + 1_000, NOW, second)).ok,
      ).toBe(false);
      unwrap(await repo.setManager('bot', 'thread', second, 'admin', true, NOW));
      unwrap(await repo.setBlockedUntil('bot', 'thread', [first], NOW + 1_000, NOW, second));
      expect(unwrap(await repo.isBlocked('bot', 'thread', first, NOW))).toBe(true);
      const protectedTarget = await repo.setBlockedUntil(
        'bot',
        'thread',
        [third, second],
        NOW + 1_000,
        NOW,
      );
      expect(protectedTarget.ok).toBe(false);
      expect(unwrap(await repo.isBlocked('bot', 'thread', third, NOW))).toBe(false);
      unwrap(await repo.setManager('bot', 'thread', second, 'admin', false, NOW));
      expect(
        (await repo.setBlockedUntil('bot', 'thread', [third], NOW + 1_000, NOW, second)).ok,
      ).toBe(false);
    });
  });

  it('retries a first timed ban that loses the insert race', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      const results = await Promise.all(
        [first, second, third].map((id) =>
          repo.setBlockedUntil('bot', 'thread', [id], NOW + 1_000, NOW),
        ),
      );
      results.forEach(unwrap);
      expect(await conn.models.ThreadModeration.countDocuments()).toBe(1);
      expect(Object.keys(await timed(conn)).sort()).toEqual([first, second, third].sort());
    });
  });

  it('prunes expired timed bans on writes and clears timed bans on allow, ban and grant', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 100, NOW));
      unwrap(await repo.blockUntil('bot', 'thread', second, NOW + 10_000, NOW));
      unwrap(await repo.setBlocked('bot', 'thread', ['alice'], true, NOW + 500));
      expect(await timed(conn)).toEqual({ [second]: NOW + 10_000 });
      unwrap(await repo.blockUntil('bot', 'thread', third, NOW + 10_000, NOW + 500));
      unwrap(await repo.setBlocked('bot', 'thread', [second, 'alice'], false, NOW + 500));
      expect(unwrap(await repo.isBlocked('bot', 'thread', second, NOW + 500))).toBe(false);
      expect(blockedIds(await repo.listBlocked('bot', 'thread', NOW + 500))).toEqual([third]);
      unwrap(await repo.setBlocked('bot', 'thread', [third], true, NOW + 500));
      expect(await timed(conn)).toEqual({});
      expect(unwrap(await repo.listBlocked('bot', 'thread', NOW + 500))).toEqual([
        { userId: third },
      ]);
      unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 10_000, NOW + 500));
      unwrap(await repo.setManager('bot', 'thread', first, 'admin', true, NOW + 500));
      expect(await timed(conn)).toEqual({});
      expect(unwrap(await repo.isBlocked('bot', 'thread', first, NOW + 500))).toBe(false);
    });
  });

  it('keeps an expired entry that a concurrent write extends before the prune', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 100, NOW));
      const model = conn.models.ThreadModeration;
      const updateOne = model.updateOne.bind(model);
      vi.spyOn(model, 'updateOne').mockImplementationOnce(((
        ...args: Parameters<typeof updateOne>
      ) => ({
        exec: async () => {
          // A vote extends the ban after the prune read it as expired.
          await updateOne(
            { thread_id: 'thread' },
            { $set: { [`blocked_until.${first}`]: NOW + 50_000 } },
          ).exec();
          return updateOne(...args).exec();
        },
      })) as unknown as typeof updateOne);
      unwrap(await repo.setBlocked('bot', 'thread', ['alice'], true, NOW + 500));
      expect(await timed(conn)).toEqual({ [first]: NOW + 50_000 });
      expect(unwrap(await repo.isBlocked('bot', 'thread', first, NOW + 500))).toBe(true);
    });
  });

  it('retries a first-insert conflict and reports failed timed writes', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      const repo = new MongoThreadModerationRepo(conn);
      const results = await Promise.all(
        [first, second, third].map((id) => repo.blockUntil('bot', 'thread', id, NOW + 1, NOW)),
      );
      results.forEach(unwrap);
      expect(await conn.models.ThreadModeration.countDocuments()).toBe(1);
      const write = vi.spyOn(conn.models.ThreadModeration, 'findOneAndUpdate');
      write.mockImplementationOnce(() => {
        throw Object.assign(new Error('duplicate'), { code: 11000 });
      });
      expect(unwrap(await repo.blockUntil('bot', 'thread', first, NOW + 5, NOW))).toBe(NOW + 5);
      write.mockImplementationOnce(() => {
        throw new Error('write unavailable');
      });
      const failed = await repo.blockUntil('bot', 'thread', first, NOW + 9, NOW);
      expect(failed.ok).toBe(false);
      if (!failed.ok)
        expect(failed.error.context.operation).toBe('MongoThreadModerationRepo.blockUntil');
    });
  });
});
