import { describe, expect, it } from 'vitest';
import { asGuildId } from '../../../src/core/ids';
import { DatabaseError } from '../../../src/core/errors';
import { isErr, unwrap } from '../../../src/core/result';
import { StaticConnectionManager, repoBuilder } from '../../helpers/static-connection-manager';
import {
  ANNOUNCEMENT_ATTENTION_RETENTION_MS,
  ANNOUNCEMENT_RETENTION_MS,
  MongoAnnouncementRepo,
  type NewAnnouncement,
} from '../../../src/persistence/repositories/announcement.repo';
import { withClosedConnection, withFreshConnection } from '../helpers/mongo';

const guildId = asGuildId('999999999999999999');
const botId = 'bot-1';
const DAY = 24 * 60 * 60 * 1000;
const buildRepo = repoBuilder(MongoAnnouncementRepo, guildId);

const post = (overrides: Partial<NewAnnouncement> = {}): NewAnnouncement => ({
  id: 'post-1',
  botId,
  guildId,
  channelId: '100000000000000001',
  authorId: '200000000000000001',
  title: 'Maintenance',
  body: 'The server restarts tonight.',
  roleId: '300000000000000001',
  accent: 'info',
  showAuthor: true,
  image: {
    name: 'announcement.png',
    contentType: 'image/png',
    size: 4,
    data: Buffer.from([1, 2, 3, 4]),
  },
  publishAt: 5_000_000,
  createdAt: 1_000_000,
  ...overrides,
});

describe('MongoAnnouncementRepo (integration)', () => {
  it('stores a scheduled post and reads it back without its image bytes', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const created = unwrap(await repo.create(post(), 1_000_000));
      expect(created).toMatchObject({ status: 'scheduled', revision: 0, messageId: null });
      unwrap(await repo.create(post({ id: 'other', botId: 'bot-2' }), 1_000_000));
      const found = unwrap(await repo.find(botId, 'post-1'));
      expect(found).toEqual({
        ...created,
        image: { name: 'announcement.png', contentType: 'image/png', size: 4 },
      });
      expect(found?.imageData).toBeUndefined();
      expect(unwrap(await repo.find(botId, 'other'))).toBeUndefined();
      expect(unwrap(await repo.listScheduled(botId)).map((entry) => entry.id)).toEqual(['post-1']);
      const stored = await connection
        .collection('announcements')
        .findOne({ _id: 'post-1' as never });
      expect(stored?.purge_at).toEqual(new Date(5_000_000 + ANNOUNCEMENT_RETENTION_MS));
    });
  });

  it('lets exactly one caller claim a post, with its bytes, then publishes and drops them', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(post(), 1_000_000));
      const claims = await Promise.all([
        repo.claim(botId, 'post-1', 'p1', 5_000_000),
        repo.claim(botId, 'post-1', 'p2', 5_000_000),
      ]);
      const winners = claims.map(unwrap).filter((entry) => entry !== undefined);
      expect(winners).toHaveLength(1);
      expect(winners[0]?.status).toBe('publishing');
      expect(winners[0]?.imageData).toEqual(Buffer.from([1, 2, 3, 4]));
      const owner = winners[0] === unwrap(claims[0]) ? 'p1' : 'p2';
      const stranger = owner === 'p1' ? 'p2' : 'p1';
      const published = {
        messageId: '400000000000000002',
        lineMessageId: '400000000000000001',
        publishedBy: 'u',
        at: 6_000_000,
      };
      expect(unwrap(await repo.markPublished(botId, 'post-1', stranger, published))).toBe(false);
      expect(unwrap(await repo.markPublished(botId, 'post-1', owner, published))).toBe(true);
      const stored = await connection
        .collection('announcements')
        .findOne({ _id: 'post-1' as never });
      expect(stored?.status).toBe('published');
      expect(stored?.message_id).toBe('400000000000000002');
      expect(stored?.line_message_id).toBe('400000000000000001');
      expect(stored?.image).toEqual({
        name: 'announcement.png',
        content_type: 'image/png',
        size: 4,
      });
      expect(stored?.claimed_by).toBeUndefined();
      expect(stored?.purge_at).toEqual(new Date(6_000_000 + ANNOUNCEMENT_RETENTION_MS));
      expect(unwrap(await repo.find(botId, 'post-1'))).toMatchObject({
        messageId: '400000000000000002',
        lineMessageId: '400000000000000001',
      });
      expect(unwrap(await repo.claim(botId, 'post-1', owner, 7_000_000))).toBeUndefined();
    });
  });

  it('records failures, missed posts and claims interrupted by a restart', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      for (const id of ['failed', 'missed', 'interrupted', 'mine'])
        unwrap(await repo.create(post({ id }), 1_000_000));
      unwrap(await repo.claim(botId, 'failed', 'p1', 2_000_000));
      expect(
        unwrap(await repo.markFailed(botId, 'failed', 'p1', 'bot_permissions', 2_000_000)),
      ).toBe(true);
      expect(unwrap(await repo.markMissed(botId, 'missed', 3_000_000))).toBe(true);
      expect(unwrap(await repo.markMissed(botId, 'failed', 3_000_000))).toBe(false);
      unwrap(await repo.claim(botId, 'interrupted', 'old-process', 2_000_000));
      unwrap(await repo.claim(botId, 'mine', 'p1', 2_000_000));
      expect(unwrap(await repo.failInterrupted(botId, 'p1', 4_000_000))).toBe(1);
      expect(unwrap(await repo.find(botId, 'failed'))).toMatchObject({
        status: 'failed',
        failure: 'bot_permissions',
      });
      expect(unwrap(await repo.find(botId, 'interrupted'))).toMatchObject({
        status: 'failed',
        failure: 'interrupted',
      });
      expect(unwrap(await repo.find(botId, 'mine'))?.status).toBe('publishing');
      const missed = await connection
        .collection('announcements')
        .findOne({ _id: 'missed' as never });
      expect(missed?.purge_at).toEqual(new Date(3_000_000 + ANNOUNCEMENT_ATTENTION_RETENTION_MS));
    });
  });

  it('lists pending posts and those published within the window for staff', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      for (const id of ['recent', 'old', 'pending', 'cancelled'])
        unwrap(await repo.create(post({ id }), 1_000_000));
      for (const [id, at] of [
        ['recent', 40 * DAY],
        ['old', 5 * DAY],
      ] as const) {
        unwrap(await repo.claim(botId, id, 'p1', at));
        unwrap(await repo.markPublished(botId, id, 'p1', { messageId: '4', publishedBy: 'u', at }));
      }
      unwrap(await repo.cancel(botId, 'cancelled', 2_000_000));
      const listed = unwrap(await repo.listForManage(botId, 40 * DAY - 30 * DAY));
      expect(listed.map((entry) => entry.id).sort()).toEqual(['pending', 'recent']);
    });
  });

  it('edits content only at the expected revision and status', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(post(), 1_000_000));
      const edited = unwrap(
        await repo.updateContent(
          botId,
          'post-1',
          0,
          ['scheduled'],
          { title: null, body: 'New body', channelId: '100000000000000002', roleId: null },
          2_000_000,
        ),
      );
      expect(edited).toMatchObject({
        title: null,
        body: 'New body',
        channelId: '100000000000000002',
        roleId: null,
        revision: 1,
        updatedAt: 2_000_000,
      });
      expect(
        unwrap(await repo.updateContent(botId, 'post-1', 0, ['scheduled'], { body: 'x' }, 3)),
      ).toBeUndefined();
      expect(
        unwrap(await repo.updateContent(botId, 'post-1', 1, ['published'], { body: 'x' }, 3)),
      ).toBeUndefined();
    });
  });

  it('changes only the fields an edit names and can move the publish time', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const created = unwrap(await repo.create(post(), 1_000_000));
      const bodyOnly = unwrap(
        await repo.updateContent(botId, 'post-1', 0, ['scheduled'], { body: 'Only the body' }, 2),
      );
      expect(bodyOnly).toMatchObject({
        title: created.title,
        body: 'Only the body',
        channelId: created.channelId,
        roleId: created.roleId,
        publishAt: created.publishAt,
        revision: 1,
      });
      const moved = unwrap(
        await repo.updateContent(botId, 'post-1', 1, ['scheduled'], { publishAt: 9_000_000 }, 3),
      );
      expect(moved).toMatchObject({ publishAt: 9_000_000, body: 'Only the body', revision: 2 });
    });
  });

  it('stores a post without an image and claims it without image bytes', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      const created = unwrap(
        await repo.create(post({ image: undefined, roleId: null }), 1_000_000),
      );
      expect(created.image).toBeNull();
      expect(created.imageData).toBeUndefined();
      const claimed = unwrap(await repo.claim(botId, 'post-1', 'process-1', 2_000_000));
      expect(claimed).toMatchObject({ status: 'publishing', image: null });
      expect(claimed?.imageData).toBeUndefined();
    });
  });

  it('reschedules failed posts, cancels pending ones and deletes published ones', async () => {
    await withFreshConnection(async (connection) => {
      const repo = await buildRepo(new StaticConnectionManager(connection));
      unwrap(await repo.create(post(), 1_000_000));
      unwrap(await repo.claim(botId, 'post-1', 'p1', 2_000_000));
      unwrap(await repo.markFailed(botId, 'post-1', 'p1', 'send_failed', 2_000_000));
      const moved = unwrap(await repo.reschedule(botId, 'post-1', 9_000_000, 3_000_000));
      expect(moved).toMatchObject({ status: 'scheduled', publishAt: 9_000_000, revision: 1 });
      expect(moved?.failure).toBeUndefined();
      expect(unwrap(await repo.cancel(botId, 'post-1', 4_000_000))).toBe(true);
      expect(unwrap(await repo.cancel(botId, 'post-1', 4_000_000))).toBe(false);
      expect(unwrap(await repo.reschedule(botId, 'post-1', 9_000_000, 5))).toBeUndefined();
      const cancelled = await connection
        .collection('announcements')
        .findOne({ _id: 'post-1' as never });
      expect(cancelled?.status).toBe('cancelled');
      expect(cancelled?.image?.data).toBeUndefined();

      unwrap(await repo.create(post({ id: 'live' }), 1_000_000));
      expect(unwrap(await repo.markDeleted(botId, 'live', 2_000_000))).toBe(false);
      unwrap(await repo.claim(botId, 'live', 'p1', 2_000_000));
      unwrap(
        await repo.markPublished(botId, 'live', 'p1', {
          messageId: '4',
          publishedBy: 'u',
          at: 2_000_000,
        }),
      );
      expect(unwrap(await repo.markDeleted(botId, 'live', 3_000_000))).toBe(true);
      expect(unwrap(await repo.find(botId, 'live'))?.status).toBe('deleted');
    });
  });

  it('declares the TTL and lookup indexes', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(guildId);
      await guild.models.Announcement.init();
      const indexes = await connection.collection('announcements').indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { purge_at: 1 }, expireAfterSeconds: 0 }),
          expect.objectContaining({ key: { bot_id: 1, status: 1, publish_at: 1 } }),
        ]),
      );
    });
  });

  it('returns a DatabaseError when the connection is closed', async () => {
    const repo = await withClosedConnection(async (connection) =>
      buildRepo(new StaticConnectionManager(connection)),
    );
    const result = await repo.find(botId, 'post-1');
    expect(isErr(result) && result.error).toBeInstanceOf(DatabaseError);
  });
});
