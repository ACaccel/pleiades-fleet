import { describe, expect, it } from 'vitest';
import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap } from '../../../src/core/result';
import { StaticConnectionManager, repoBuilder } from '../../helpers/static-connection-manager';
import {
  MODERATION_VOTE_RETENTION_MS,
  MongoModerationVoteRepo,
  type NewModerationVote,
} from '../../../src/persistence/repositories/moderation-vote.repo';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999999');
const botId = 'bot-1';
const buildRepo = repoBuilder(MongoModerationVoteRepo, guildId);

type NewTimeoutVote = Extract<NewModerationVote, { readonly kind: 'timeout' }>;
type NewThreadBanVote = Extract<NewModerationVote, { readonly kind: 'thread_ban' }>;

const vote = (overrides: Partial<NewTimeoutVote> = {}): NewTimeoutVote => ({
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

const threadVote = (overrides: Partial<NewThreadBanVote> = {}): NewThreadBanVote => {
  const { durationMinutes: _minutes, ...base } = vote();
  return { ...base, kind: 'thread_ban', banDurationSeconds: 90, ...overrides };
};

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
          ballots: {},
        },
      ]);
    });
  });

  it('judges a vote once and closes it with a 30-day purge time', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(vote({ threshold: { mode: 'fixed', required: 5 } })));
      const [first, second] = await Promise.all([
        repo.beginJudging(botId, 'a'.repeat(24), 'p1'),
        repo.beginJudging(botId, 'a'.repeat(24), 'p1'),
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

  it('reopens votes another process left in judging and keeps their lock', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const thread = threadVote;
      unwrap(await repo.create(thread({ id: '1'.repeat(24) })));
      unwrap(
        await repo.create(
          thread({
            id: '2'.repeat(24),
            targetId: '200000000000000008',
            initiatorId: '200000000000000009',
          }),
        ),
      );
      expect(unwrap(await repo.beginJudging(botId, '1'.repeat(24), 'crashed'))).toBeDefined();
      expect(unwrap(await repo.beginJudging(botId, '2'.repeat(24), 'current'))).toBeDefined();
      expect(unwrap(await repo.reopenInterrupted('other-bot', 'current'))).toBe(0);
      expect(unwrap(await repo.reopenInterrupted(botId, 'current'))).toBe(1);
      const open = unwrap(await repo.listOpen(botId));
      expect(open.map((entry) => entry.id)).toEqual(['1'.repeat(24)]);
      expect(
        unwrap(
          await repo.create(thread({ id: '3'.repeat(24), initiatorId: '200000000000000007' })),
        ),
      ).toBe('target_busy');
      expect(unwrap(await repo.beginJudging(botId, '1'.repeat(24), 'current'))).toBeDefined();
      expect(unwrap(await repo.reopenInterrupted(botId, 'current'))).toBe(0);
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
      expect(unwrap(await repo.beginJudging('other-bot', 'a'.repeat(24), 'p1'))).toBeUndefined();
      expect(unwrap(await repo.close('other-bot', 'a'.repeat(24), 'open', 'cancelled', 5))).toBe(
        false,
      );
      expect(unwrap(await repo.close(botId, 'a'.repeat(24), 'open', 'cancelled', 5))).toBe(true);
      expect(unwrap(await repo.beginJudging(botId, 'a'.repeat(24), 'p1'))).toBeUndefined();
    });
  });

  it('records a judged punishment and lists only this bot’s punishments still in force', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const ids = ['a', 'b', 'c'].map((letter) => letter.repeat(24));
      unwrap(await repo.create(vote({ id: ids[0]! })));
      unwrap(await repo.create(vote({ id: ids[1]!, targetId: '200000000000000003' })));
      unwrap(await repo.create(vote({ id: ids[2]!, botId: 'other-bot' })));
      expect(unwrap(await repo.recordPunishment(botId, ids[0]!, 'message_ban', 5_000))).toBe(true);
      expect(unwrap(await repo.recordPunishment(botId, ids[1]!, 'timeout', 3_000))).toBe(true);
      expect(unwrap(await repo.recordPunishment('other-bot', ids[2]!, 'timeout', 5_000))).toBe(
        true,
      );
      expect(unwrap(await repo.recordPunishment(botId, 'd'.repeat(24), 'timeout', 5_000))).toBe(
        false,
      );
      const punishing = unwrap(await repo.listPunishing(botId, 4_000));
      expect(punishing.map((entry) => [entry.id, entry.punishment])).toEqual([
        [ids[0], { mode: 'message_ban', until: 5_000 }],
      ]);
      expect(unwrap(await repo.listPunishing(botId, 5_000))).toEqual([]);
    });
  });

  it('allows one undecided thread vote per target and per initiator in a thread', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const thread = threadVote;
      expect(unwrap(await repo.create(thread({ id: '1'.repeat(24) })))).toBe('created');
      expect(
        unwrap(
          await repo.create(thread({ id: '2'.repeat(24), initiatorId: '200000000000000009' })),
        ),
      ).toBe('target_busy');
      expect(
        unwrap(await repo.create(thread({ id: '3'.repeat(24), targetId: '200000000000000009' }))),
      ).toBe('initiator_busy');
      expect(
        unwrap(
          await repo.create(
            thread({
              id: '4'.repeat(24),
              channelId: '100000000000000009',
            }),
          ),
        ),
      ).toBe('created');
      expect(unwrap(await repo.create(vote({ id: '5'.repeat(24) })))).toBe('created');
      unwrap(await repo.close(botId, '1'.repeat(24), 'open', 'failed', 4_000_000));
      expect(
        unwrap(
          await repo.create(thread({ id: '6'.repeat(24), initiatorId: '200000000000000009' })),
        ),
      ).toBe('created');
      expect(
        unwrap(await repo.hasRecentFailure(botId, vote().channelId, vote().targetId, 4_000_000)),
      ).toBe(true);
      expect(
        unwrap(await repo.hasRecentFailure(botId, vote().channelId, vote().targetId, 4_000_001)),
      ).toBe(false);
    });
  });

  it('casts, switches and withdraws ballots only while the vote is open', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const id = '7'.repeat(24);
      const voter = '300000000000000009';
      unwrap(await repo.create(threadVote({ id })));
      const cast = unwrap(await repo.castBallot(botId, id, voter, 'yes', 1_500_000));
      expect(cast).toMatchObject({ status: 'cast', vote: { ballots: { [voter]: 'yes' } } });
      const switched = unwrap(await repo.castBallot(botId, id, voter, 'no', 1_500_000));
      expect(switched).toMatchObject({ status: 'cast', vote: { ballots: { [voter]: 'no' } } });
      const withdrawn = unwrap(await repo.castBallot(botId, id, voter, 'no', 1_500_000));
      expect(withdrawn).toMatchObject({ status: 'retracted', vote: { ballots: {} } });
      expect(unwrap(await repo.castBallot(botId, id, voter, 'yes', 2_000_000))).toEqual({
        status: 'closed',
      });
      expect(unwrap(await repo.find(botId, id))?.ballots).toEqual({});
      await expect(repo.castBallot(botId, id, 'x.$y', 'yes', 1_500_000)).rejects.toThrow(TypeError);
      const timeout = unwrap(await repo.find(botId, 'a'.repeat(24)));
      expect(timeout).toBeUndefined();
    });
  });

  it('takes ballots on /vote timeout votes and stores the mode earlier releases read', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const voter = '300000000000000009';
      const id = '8'.repeat(24);
      unwrap(await repo.create(vote({ id })));
      expect(unwrap(await repo.find(botId, id))).toMatchObject({ ballots: {} });
      expect(
        await connection.collection('moderation_votes').findOne({ _id: id as never }),
      ).toMatchObject({ ballot_mode: 'button' });
      expect(unwrap(await repo.castBallot(botId, id, voter, 'no', 1_500_000))).toMatchObject({
        status: 'cast',
        vote: { kind: 'timeout', ballots: { [voter]: 'no' } },
      });
    });
  });

  it('reads a closed vote stored before ballot_mode with empty ballots', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const id = 'c'.repeat(24);
      await connection.collection('moderation_votes').insertOne({
        _id: id as never,
        bot_id: botId,
        guild_id: guildId,
        channel_id: '100000000000000001',
        message_id: '400000000000000001',
        kind: 'timeout',
        target_id: '200000000000000003',
        initiator_id: '200000000000000002',
        threshold: { mode: 'fixed', required: 2 },
        voter_role_ids: [],
        duration_minutes: 2,
        ends_at: 2_000_000,
        status: 'failed',
        created_at: 1_000_000,
        closed_at: 2_000_000,
        purge_at: new Date(2_000_000 + MODERATION_VOTE_RETENTION_MS),
      });
      expect(unwrap(await repo.find(botId, id))).toMatchObject({ status: 'failed', ballots: {} });
      expect(
        unwrap(await repo.castBallot(botId, id, '300000000000000009', 'yes', 1_500_000)),
      ).toEqual({ status: 'closed' });
      expect(unwrap(await repo.listOpen(botId))).toEqual([]);
    });
  });

  it('refuses to read a thread vote stored without its ban length', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const id = 'e'.repeat(24);
      unwrap(await repo.create(threadVote({ id })));
      await connection
        .collection('moderation_votes')
        .updateOne({ _id: id as never }, { $unset: { ban_duration_seconds: '' } });
      expect(isErr(await repo.find(botId, id))).toBe(true);
    });
  });

  it.each([
    ['hours', { ban_duration_hours: 6 }, 21_600],
    ['minutes', { ban_duration_minutes: 90 }, 5400],
  ])('reads a thread vote stored with its ban length in %s', async (_unit, stored, seconds) => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const id = 'f'.repeat(24);
      unwrap(await repo.create(threadVote({ id })));
      await connection
        .collection('moderation_votes')
        .updateOne({ _id: id as never }, { $unset: { ban_duration_seconds: '' }, $set: stored });
      expect(unwrap(await repo.find(botId, id))).toMatchObject({ banDurationSeconds: seconds });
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
