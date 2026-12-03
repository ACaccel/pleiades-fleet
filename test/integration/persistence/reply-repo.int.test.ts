/**
 * Integration coverage for `MongoReplyRepo`: one case per public method,
 * the keyword/random split (including entries stored before types
 * existed, which read as keyword entries), and the "absent" branches of
 * `findById` / `deleteById`.
 *
 * Every repo method returns `Result<T, DatabaseError>`. The happy-path
 * cases unwrap with the test-only `unwrap`; the closed-connection case
 * asserts the `err(DatabaseError)` channel directly.
 */
import { describe, expect, it } from 'vitest';
import type { Connection } from 'mongoose';
import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap } from '../../../src/core/result';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { MongoReplyRepo } from '../../../src/persistence/repositories/reply.repo';
import type { GuildConnection } from '../../../src/persistence/connection';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999999');

const open = async (
  connection: Connection,
): Promise<{ readonly repo: MongoReplyRepo; readonly conn: GuildConnection }> => {
  const conn = await new StaticConnectionManager(connection).getConnection(guildId);
  return { repo: new MongoReplyRepo(conn), conn };
};

const keyword = (input: string, reply: string) => ({ type: 'keyword' as const, input, reply });
const random = (reply: string) => ({ type: 'random' as const, reply });

describe('MongoReplyRepo (integration)', () => {
  it('create persists keyword and random entries', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      const doc = unwrap(await repo.create(keyword('hello', 'world'), 'u-creator'));
      expect(doc).toMatchObject({ type: 'keyword', input: 'hello', reply: 'world' });
      expect(doc.created_by).toBe('u-creator');
      const pooled = unwrap(await repo.create(random('boo'), 'u-creator'));
      expect(pooled).toMatchObject({ type: 'random', reply: 'boo' });
      expect(pooled.input).toBeUndefined();
    });
  });

  it('rejects a keyword entry without input', async () => {
    await withFreshConnection(async (connection) => {
      const { conn } = await open(connection);
      await expect(
        conn.models.Reply.create({ type: 'keyword', reply: 'x', created_by: 'u' }),
      ).rejects.toThrow(/input/u);
    });
  });

  it('indexes input and type so lookups do not scan the collection', async () => {
    await withFreshConnection(async (connection) => {
      const { repo, conn } = await open(connection);
      unwrap(await repo.create(keyword('a', '1'), 'u-creator'));

      const indexes = await conn.models.Reply.collection.indexes();
      expect(indexes).toContainEqual(expect.objectContaining({ key: { input: 1 } }));
      expect(indexes).toContainEqual(expect.objectContaining({ key: { type: 1 } }));
      const plan = await conn.models.Reply.find({ input: 'a' }).explain('queryPlanner');
      expect(JSON.stringify(plan)).toContain('IXSCAN');
      expect(JSON.stringify(plan)).not.toContain('COLLSCAN');
    });
  });

  it('countAll and countByCreator count the guild and one member', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      expect(unwrap(await repo.countAll())).toBe(0);
      unwrap(await repo.create(keyword('a', '1'), 'u-one'));
      unwrap(await repo.create(random('2'), 'u-one'));
      unwrap(await repo.create(keyword('c', '3'), 'u-two'));
      expect(unwrap(await repo.countAll())).toBe(3);
      expect(unwrap(await repo.countByCreator('u-one'))).toBe(2);
      expect(unwrap(await repo.countByCreator('nobody'))).toBe(0);
    });
  });

  it('findExact matches type, input and reply', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      unwrap(await repo.create(keyword('hi', 'there'), 'u-creator'));
      unwrap(await repo.create(keyword('hi', 'world'), 'u-creator'));
      unwrap(await repo.create(random('there'), 'u-creator'));
      const exact = unwrap(await repo.findExact(keyword('hi', 'there')));
      expect(exact.map((doc) => doc.type)).toEqual(['keyword']);
      expect(unwrap(await repo.findExact(random('there')))).toHaveLength(1);
      expect(unwrap(await repo.findExact(random('world')))).toHaveLength(0);
    });
  });

  it('findByInput returns keyword entries only, untyped ones included', async () => {
    await withFreshConnection(async (connection) => {
      const { repo, conn } = await open(connection);
      unwrap(await repo.create(keyword('q', 'a1'), 'u-creator'));
      await conn.models.Reply.collection.insertOne({ input: 'q', reply: 'legacy' });
      // A random entry that kept its old input must not answer that input.
      await conn.models.Reply.collection.insertOne({ type: 'random', input: 'q', reply: 'pool' });
      unwrap(await repo.create(keyword('other', 'noise'), 'u-creator'));
      const got = unwrap(await repo.findByInput('q'));
      expect(got.map((d) => d.reply).sort()).toEqual(['a1', 'legacy']);
    });
  });

  it('sampleRandom draws from the random pool only', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      expect(unwrap(await repo.sampleRandom())).toBeUndefined();
      unwrap(await repo.create(keyword('k', 'keyword'), 'u-creator'));
      unwrap(await repo.create(random('pool'), 'u-creator'));
      for (let i = 0; i < 5; i += 1) expect(unwrap(await repo.sampleRandom())?.reply).toBe('pool');
    });
  });

  it('listKeywords lists distinct keywords, sorted', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      unwrap(await repo.create(keyword('b', '1'), 'u'));
      unwrap(await repo.create(keyword('a', '2'), 'u'));
      unwrap(await repo.create(keyword('b', '3'), 'u'));
      unwrap(await repo.create(random('4'), 'u'));
      expect(unwrap(await repo.listKeywords())).toEqual(['a', 'b']);
    });
  });

  it('listPage filters, counts and pages newest first', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      for (const reply of ['1', '2', '3']) unwrap(await repo.create(keyword('k', reply), 'u'));
      unwrap(await repo.create(keyword('other', '4'), 'u'));
      unwrap(await repo.create(random('5'), 'u'));

      const all = unwrap(await repo.listPage({}, 0, 2));
      expect(all.total).toBe(5);
      expect(all.items.map((doc) => doc.reply)).toEqual(['5', '4']);
      const second = unwrap(await repo.listPage({}, 2, 2));
      expect(second.items.map((doc) => doc.reply)).toEqual(['3', '2']);
      expect(unwrap(await repo.listPage({ type: 'random' }, 0, 10)).total).toBe(1);
      expect(unwrap(await repo.listPage({ type: 'keyword' }, 0, 10)).total).toBe(4);
      const one = unwrap(await repo.listPage({ type: 'keyword', input: 'k' }, 0, 10));
      expect(one.items.map((doc) => doc.reply)).toEqual(['3', '2', '1']);
    });
  });

  it('findById returns the stored doc when present', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      const created = unwrap(await repo.create(keyword('k', 'v'), 'u-creator'));
      const found = unwrap(await repo.findById(created._id.toString()));
      expect(found?.reply).toBe('v');
    });
  });

  it('findById returns ok(undefined) for an unknown or malformed id', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      expect(unwrap(await repo.findById('507f1f77bcf86cd799439011'))).toBeUndefined();
      expect(unwrap(await repo.findById('not-an-id'))).toBeUndefined();
    });
  });

  it('deleteById removes a stored doc and returns true', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      const created = unwrap(await repo.create(keyword('k', 'v'), 'u-creator'));
      expect(unwrap(await repo.deleteById(created._id.toString()))).toBe(true);
      expect(unwrap(await repo.findById(created._id.toString()))).toBeUndefined();
    });
  });

  it('deleteById returns false when nothing was removed', async () => {
    await withFreshConnection(async (connection) => {
      const { repo } = await open(connection);
      expect(unwrap(await repo.deleteById('507f1f77bcf86cd799439011'))).toBe(false);
      expect(unwrap(await repo.deleteById('nope'))).toBe(false);
    });
  });

  it('findByInput resolves to err(DatabaseError) when the connection is closed', async () => {
    const repo = await withClosedConnection(
      async (connection) =>
        new MongoReplyRepo(await new StaticConnectionManager(connection).getConnection(guildId)),
    );

    const result = await repo.findByInput('anything');
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error).toBeInstanceOf(DatabaseError);
      expect(result.error.context.operation).toBe('MongoReplyRepo.findByInput');
    }
  });
});
