import { describe, expect, it } from 'vitest';
import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap } from '../../../src/core/result';
import { StaticConnectionManager } from '../../../src/infra/mongo/connection-manager';
import {
  MODERATION_VOTE_RETENTION_MS,
  MongoModerationVoteRepo,
  type NewModerationVote,
} from '../../../src/persistence/repositories/moderation-vote.repo';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999999');
const botId = 'bot-1';
const buildRepo = async (m: StaticConnectionManager): Promise<MongoModerationVoteRepo> =>
  new MongoModerationVoteRepo(await m.getConnection(guildId));

const vote = (overrides: Partial<NewModerationVote> = {}): NewModerationVote => ({
  id: 'a'.repeat(24),
  botId,
  guildId,
  channelId: '100000000000000001',
  kind: 'timeout',
  targetId: '200000000000000001',
  initiatorId: '200000000000000002',
  threshold: { mode: 'dynamic', required: 4, active: 12, activeCapped: false, ratioPercent: 30 },
  voterRoleIds: ['300000000000000001'],
  durationMinutes: 3,
  endsAt: 2_000_000,
  createdAt: 1_000_000,
  ...overrides,
});

describe('MongoModerationVoteRepo (integration)', () => {
  it('round-trips an open vote, binds its message once and lists it for recovery', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(vote()));
      unwrap(await repo.create(vote({ id: 'b'.repeat(24), botId: 'other-bot' })));
      expect(unwrap(await repo.bindMessage(botId, 'a'.repeat(24), '400000000000000001'))).toBe(
        true,
      );
      expect(unwrap(await repo.bindMessage(botId, 'a'.repeat(24), '400000000000000002'))).toBe(
        false,
      );
      const open = unwrap(await repo.listOpen(botId));
      expect(open).toEqual([
        {
          ...vote(),
          messageId: '400000000000000001',
          status: 'open',
        },
      ]);
    });
  });

  it('judges a vote once and closes it with a 30-day purge time', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(vote({ threshold: { mode: 'fixed', required: 5 } })));
      const [first, second] = await Promise.all([
        repo.beginJudging(botId, 'a'.repeat(24)),
        repo.beginJudging(botId, 'a'.repeat(24)),
      ]);
      const winners = [unwrap(first), unwrap(second)].filter((entry) => entry !== undefined);
      expect(winners).toHaveLength(1);
      expect(winners[0]?.status).toBe('judging');
      expect(winners[0]?.threshold).toEqual({ mode: 'fixed', required: 5 });
      expect(unwrap(await repo.close(botId, 'a'.repeat(24), 'open', 'passed', 3_000_000))).toBe(
        false,
      );
      expect(unwrap(await repo.close(botId, 'a'.repeat(24), 'judging', 'failed', 3_000_000))).toBe(
        true,
      );
      expect(unwrap(await repo.listOpen(botId))).toEqual([]);
      const stored = await connection
        .collection('moderation_votes')
        .findOne({ _id: 'a'.repeat(24) as never });
      expect(stored?.status).toBe('failed');
      expect(stored?.closed_at).toBe(3_000_000);
      expect((stored?.purge_at as Date).getTime()).toBe(3_000_000 + MODERATION_VOTE_RETENTION_MS);
    });
  });

  it('expires records through a TTL index and purges abandoned votes after their deadline', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(guildId);
      await guild.models.ModerationVote.init();
      const repo = new MongoModerationVoteRepo(guild);
      unwrap(await repo.create(vote()));
      const indexes = await connection.collection('moderation_votes').indexes();
      expect(indexes).toContainEqual(
        expect.objectContaining({ key: { purge_at: 1 }, expireAfterSeconds: 0 }),
      );
      const stored = await connection
        .collection('moderation_votes')
        .findOne({ _id: 'a'.repeat(24) as never });
      expect((stored?.purge_at as Date).getTime()).toBe(2_000_000 + MODERATION_VOTE_RETENTION_MS);
    });
  });

  it('cancels an open vote directly and ignores other bots', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(vote()));
      expect(unwrap(await repo.beginJudging('other-bot', 'a'.repeat(24)))).toBeUndefined();
      expect(unwrap(await repo.close('other-bot', 'a'.repeat(24), 'open', 'cancelled', 5))).toBe(
        false,
      );
      expect(unwrap(await repo.close(botId, 'a'.repeat(24), 'open', 'cancelled', 5))).toBe(true);
      expect(unwrap(await repo.beginJudging(botId, 'a'.repeat(24)))).toBeUndefined();
    });
  });

  it('resolves to err(DatabaseError) when the connection is closed', async () => {
    const repo = await withClosedConnection(
      async (connection) =>
        new MongoModerationVoteRepo(
          await new StaticConnectionManager(connection).getConnection(guildId),
        ),
    );
    const result = await repo.listOpen(botId);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error).toBeInstanceOf(DatabaseError);
      expect(result.error.context.operation).toBe('MongoModerationVoteRepo.listOpen');
    }
  });
});
