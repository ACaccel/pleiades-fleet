import { describe, expect, it } from 'vitest';
import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap } from '../../../src/core/result';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import {
  MongoGiveawayRepo,
  type GiveawayInput,
} from '../../../src/persistence/repositories/giveaway.repo';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999999');
const buildRepo = async (m: StaticConnectionManager): Promise<MongoGiveawayRepo> =>
  new MongoGiveawayRepo(await m.getConnection(guildId));

const input = (overrides: Partial<GiveawayInput> & { message_id: string }): GiveawayInput => ({
  winner_num: 1,
  prize: 'mug',
  end_time: Date.now() + 60_000,
  channel_id: 'c1',
  prize_owner_id: 'u1',
  participants: [],
  ...overrides,
});

describe('MongoGiveawayRepo (integration)', () => {
  it('create persists and findByMessageId returns the same doc', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(input({ message_id: 'm1' })));
      expect(unwrap(await repo.findByMessageId('m1'))?.prize).toBe('mug');
    });
  });

  it('indexes message_id so per-card lookups do not scan the collection', async () => {
    await withFreshConnection(async (connection) => {
      const conn = await new StaticConnectionManager(connection).getConnection(guildId);
      unwrap(await new MongoGiveawayRepo(conn).create(input({ message_id: 'm1' })));
      const indexes = await conn.models.Giveaway.collection.indexes();
      expect(indexes).toContainEqual(expect.objectContaining({ key: { message_id: 1 } }));
      const plan = await conn.models.Giveaway.find({ message_id: 'm1' }).explain('queryPlanner');
      expect(JSON.stringify(plan)).toContain('IXSCAN');
    });
  });

  it('findByMessageId returns ok(undefined) for an unknown message id', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      expect(unwrap(await repo.findByMessageId('missing'))).toBeUndefined();
    });
  });

  it('listAll returns every giveaway (used by reboot job)', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(input({ message_id: 'm1' })));
      unwrap(await repo.create(input({ message_id: 'm2', prize: 'hat' })));
      const all = unwrap(await repo.listAll());
      expect(all.map((d) => d.message_id).sort()).toEqual(['m1', 'm2']);
    });
  });

  it('enters and withdraws a member once each, and keeps the description', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(input({ message_id: 'm1', description: 'notes' })));
      expect(unwrap(await repo.addParticipant('m1', 'u2'))).toBe(true);
      expect(unwrap(await repo.addParticipant('m1', 'u2'))).toBe(false);
      expect(unwrap(await repo.findByMessageId('m1'))?.participants).toEqual(['u2']);
      expect(unwrap(await repo.findByMessageId('m1'))?.description).toBe('notes');
      expect(unwrap(await repo.removeParticipant('m1', 'u2'))).toBe(true);
      expect(unwrap(await repo.removeParticipant('m1', 'u2'))).toBe(false);
      expect(unwrap(await repo.addParticipant('missing', 'u2'))).toBe(false);
    });
  });

  it('deleteByMessageId removes and returns true / false correctly', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(input({ message_id: 'm1' })));
      expect(unwrap(await repo.deleteByMessageId('m1'))).toBe(true);
      expect(unwrap(await repo.deleteByMessageId('m1'))).toBe(false);
    });
  });

  it('listAll resolves to err(DatabaseError) when the connection is closed', async () => {
    const repo = await withClosedConnection(
      async (connection) =>
        new MongoGiveawayRepo(await new StaticConnectionManager(connection).getConnection(guildId)),
    );

    const result = await repo.listAll();
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error).toBeInstanceOf(DatabaseError);
      expect(result.error.context.operation).toBe('MongoGiveawayRepo.listAll');
    }
  });
});
