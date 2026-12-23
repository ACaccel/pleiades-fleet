/** `MongoRollCallRepo`: only called members check in, once, and only while open. */
import { describe, expect, it } from 'vitest';
import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap, type Result } from '../../../src/core/result';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { MongoRollCallRepo } from '../../../src/persistence/repositories/roll-call.repo';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999996');

describe('MongoRollCallRepo (integration)', () => {
  it('checks in called members once and stops at close', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoRollCallRepo(
        await new StaticConnectionManager(connection).getConnection(guildId),
      );
      unwrap(
        await repo.create({
          message_id: 'm1',
          channel_id: 'c1',
          creator_id: 'caller',
          persona: 'Bot',
          targets: ['u1', 'u2'],
        }),
      );
      expect(unwrap(await repo.checkIn('m1', 'u1'))).toBe(true);
      expect(unwrap(await repo.checkIn('m1', 'u1'))).toBe(false);
      expect(unwrap(await repo.checkIn('m1', 'stranger'))).toBe(false);
      expect(unwrap(await repo.listOpen())).toHaveLength(1);

      expect(unwrap(await repo.close('m1', new Date(Date.now() + 1000)))).toBe(true);
      expect(unwrap(await repo.close('m1', new Date()))).toBe(false);
      expect(unwrap(await repo.checkIn('m1', 'u2'))).toBe(false);
      expect(unwrap(await repo.findByMessageId('m1'))?.present).toEqual(['u1']);
      expect(unwrap(await repo.listOpen())).toHaveLength(0);
    });
  });

  it('keeps the pinging line beside the card it belongs to', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoRollCallRepo(
        await new StaticConnectionManager(connection).getConnection(guildId),
      );
      unwrap(
        await repo.create({
          message_id: 'card',
          line_message_id: 'line',
          channel_id: 'c1',
          creator_id: 'caller',
          persona: 'Bot',
          targets: ['u1'],
        }),
      );
      expect(unwrap(await repo.findByMessageId('card'))?.line_message_id).toBe('line');
    });
  });
});

describe('MongoRollCallRepo driver failures (integration)', () => {
  const calls: readonly [
    string,
    (repo: MongoRollCallRepo) => Promise<Result<unknown, DatabaseError>>,
  ][] = [
    [
      'create',
      (repo) =>
        repo.create({
          message_id: 'm1',
          channel_id: 'c1',
          creator_id: 'caller',
          persona: 'Bot',
          targets: ['u1'],
        }),
    ],
    ['findByMessageId', (repo) => repo.findByMessageId('m1')],
    ['listOpen', (repo) => repo.listOpen()],
    ['checkIn', (repo) => repo.checkIn('m1', 'u1')],
    ['close', (repo) => repo.close('m1', new Date())],
  ];

  it.each(calls)(
    '%s resolves to err(DatabaseError) when the connection is closed',
    async (name, call) => {
      const repo = await withClosedConnection(
        async (connection) =>
          new MongoRollCallRepo(
            await new StaticConnectionManager(connection).getConnection(guildId),
          ),
      );

      const result = await call(repo);

      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.error).toBeInstanceOf(DatabaseError);
        expect(result.error.context.operation).toBe(`MongoRollCallRepo.${name}`);
      }
    },
  );
});
