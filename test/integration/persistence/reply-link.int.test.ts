import { describe, expect, it } from 'vitest';

import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap } from '../../../src/core/result';
import { MongoReplyLinkRepo } from '../../../src/persistence/repositories/reply-link.repo';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const fixture = async (
  run: (
    repo: MongoReplyLinkRepo,
    conn: Awaited<ReturnType<StaticConnectionManager['getConnection']>>,
  ) => Promise<void>,
): Promise<void> => {
  await withFreshConnection(async (connection) => {
    const conn = await new StaticConnectionManager(connection).getConnection(
      asGuildId('999999999999999999'),
    );
    await run(new MongoReplyLinkRepo(conn), conn);
  });
};

const NOW = new Date('2026-12-16T00:00:00Z');
const LATER = new Date('2026-12-23T00:00:00Z');

describe('reply link persistence (integration)', () => {
  it('collects the replies of one message and hands them out once, across reconstruction', async () => {
    await fixture(async (repo, conn) => {
      unwrap(await repo.record('bot', 'channel', 'message', 'reply-1', LATER));
      unwrap(await repo.record('bot', 'channel', 'message', 'reply-2', LATER));
      unwrap(await repo.record('bot', 'channel', 'message', 'reply-1', LATER));

      const restarted = new MongoReplyLinkRepo(conn);
      expect(unwrap(await restarted.take('bot', ['message'], NOW))).toEqual([
        { messageId: 'message', channelId: 'channel', replyIds: ['reply-1', 'reply-2'] },
      ]);
      expect(unwrap(await restarted.take('bot', ['message'], NOW))).toEqual([]);
      expect(await conn.models.ReplyLink.countDocuments()).toBe(0);
    });
  });

  it('stores ids and the expiry only, under a unique key and a TTL index', async () => {
    await fixture(async (repo, conn) => {
      unwrap(await repo.record('bot', 'channel', 'message', 'reply', LATER));

      const doc = await conn.models.ReplyLink.findOne({ message_id: 'message' }).lean().exec();
      expect(Object.keys(doc ?? {}).sort()).toEqual(
        ['_id', '__v', 'bot_id', 'channel_id', 'message_id', 'reply_ids', 'expires_at'].sort(),
      );
      expect(doc?.expires_at).toEqual(LATER);
      const indexes = await conn.models.ReplyLink.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { bot_id: 1, message_id: 1 }, unique: true }),
          expect.objectContaining({ key: { expires_at: 1 }, expireAfterSeconds: 0 }),
        ]),
      );
    });
  });

  it('keeps the first expiry when later replies are added', async () => {
    await fixture(async (repo, conn) => {
      unwrap(await repo.record('bot', 'channel', 'message', 'reply-1', LATER));
      unwrap(
        await repo.record('bot', 'channel', 'message', 'reply-2', new Date(LATER.getTime() + 1000)),
      );

      const doc = await conn.models.ReplyLink.findOne().lean().exec();
      expect(doc?.expires_at).toEqual(LATER);
    });
  });

  it('isolates bots and takes only the named messages', async () => {
    await fixture(async (repo) => {
      unwrap(await repo.record('bot', 'channel', 'm1', 'r1', LATER));
      unwrap(await repo.record('bot', 'channel', 'm2', 'r2', LATER));
      unwrap(await repo.record('other', 'channel', 'm1', 'r3', LATER));

      expect(unwrap(await repo.take('bot', ['m1', 'absent'], NOW))).toEqual([
        { messageId: 'm1', channelId: 'channel', replyIds: ['r1'] },
      ]);
      expect(unwrap(await repo.take('bot', [], NOW))).toEqual([]);
      expect(unwrap(await repo.take('other', ['m1'], NOW))).toEqual([
        { messageId: 'm1', channelId: 'channel', replyIds: ['r3'] },
      ]);
      expect(unwrap(await repo.take('bot', ['m2'], NOW))).toEqual([
        { messageId: 'm2', channelId: 'channel', replyIds: ['r2'] },
      ]);
    });
  });

  it('removes an expired link without handing out its replies', async () => {
    await fixture(async (repo, conn) => {
      unwrap(await repo.record('bot', 'channel', 'message', 'reply', NOW));

      expect(unwrap(await repo.take('bot', ['message'], NOW))).toEqual([]);
      expect(await conn.models.ReplyLink.countDocuments()).toBe(0);
    });
  });

  it('keeps every reply when first replies to one message race', async () => {
    await fixture(async (repo) => {
      const ids = Array.from({ length: 8 }, (_, index) => `reply-${index}`);
      const results = await Promise.all(
        ids.map((id) => repo.record('bot', 'channel', 'message', id, LATER)),
      );
      results.forEach((result) => unwrap(result));

      const [link] = unwrap(await repo.take('bot', ['message'], NOW));
      expect([...(link?.replyIds ?? [])].sort()).toEqual(ids);
    });
  });
});

describe('reply link driver failures (integration)', () => {
  const closedRepo = (): Promise<MongoReplyLinkRepo> =>
    withClosedConnection(
      async (connection) =>
        new MongoReplyLinkRepo(
          await new StaticConnectionManager(connection).getConnection(
            asGuildId('999999999999999999'),
          ),
        ),
    );

  it('record resolves to err(DatabaseError) when the connection is closed', async () => {
    const result = await (await closedRepo()).record('bot', 'channel', 'message', 'reply', LATER);

    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error).toBeInstanceOf(DatabaseError);
      expect(result.error.context.operation).toBe('MongoReplyLinkRepo.record');
    }
  });

  it('take resolves to err(DatabaseError) when the connection is closed', async () => {
    const result = await (await closedRepo()).take('bot', ['message'], NOW);

    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error).toBeInstanceOf(DatabaseError);
      expect(result.error.context.operation).toBe('MongoReplyLinkRepo.take');
    }
  });

  it('take answers an empty list for no ids without touching the database', async () => {
    expect(unwrap(await (await closedRepo()).take('bot', [], NOW))).toEqual([]);
  });
});
