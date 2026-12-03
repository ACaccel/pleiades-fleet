/* eslint-disable import-x/first */
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scheduled: Array<{ when: Date; run: () => void; cancel: ReturnType<typeof vi.fn> }> = [];
vi.mock('node-schedule', () => ({
  default: {
    scheduleJob: (when: Date, run: () => void) => {
      const job = { when, run, cancel: vi.fn() };
      scheduled.push(job);
      return job;
    },
  },
}));

import {
  cancelAnnouncement,
  deletePublishedAnnouncement,
  editAnnouncement,
  listManageable,
  MANAGE_PUBLISHED_WINDOW_MS,
  publishPendingNow,
  rescheduleAnnouncement,
} from '../../../../src/application/announcement/manage';
import {
  announcementJobKey,
  scheduleAnnouncement,
} from '../../../../src/application/announcement/service';
import { announcementFixture, AUTHOR_ID, GUILD_ID, ROLE_ID } from '../../../fixtures/announcement';
import { NOW, serviceHarness } from './harness';

afterEach(() => {
  scheduled.length = 0;
});

const published = announcementFixture({
  status: 'published',
  messageId: '400000000000000001',
  publishedAt: NOW - 1000,
  image: { name: 'announcement.png', contentType: 'image/png', size: 1 },
});

describe('editAnnouncement', () => {
  it('moves a scheduled post to another channel and role without touching Discord', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture());
    const outcome = await editAnnouncement(
      h.deps,
      announcementFixture(),
      { title: 'New', body: 'Body', roleId: ROLE_ID },
      h.member(AUTHOR_ID) as never,
    );
    expect(outcome).toMatchObject({
      status: 'edited',
      announcement: { title: 'New', body: 'Body', roleId: ROLE_ID, revision: 1 },
    });
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('edits a published message in place, keeping its image attachment', async () => {
    const h = serviceHarness();
    h.repo.seed(published);
    const outcome = await editAnnouncement(
      h.deps,
      published,
      { title: 'Fixed', body: 'Corrected', roleId: ROLE_ID },
      h.member(AUTHOR_ID) as never,
    );
    expect(outcome.status).toBe('edited');
    const [messageId, payload] = h.edit.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(messageId).toBe('400000000000000001');
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload).not.toHaveProperty('attachments');
    expect(payload).not.toHaveProperty('files');
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(JSON.stringify(payload.components)).toContain('Corrected');
    expect(JSON.stringify(payload.components)).toContain('attachment://announcement.png');
    expect(h.repo.posts.get('post-1')).toMatchObject({ body: 'Corrected', roleId: null });
  });

  describe('with a ping line', () => {
    const withLine = announcementFixture({
      status: 'published',
      roleId: ROLE_ID,
      title: 'Maintenance',
      messageId: '400000000000000002',
      lineMessageId: '400000000000000001',
      publishedAt: NOW - 1000,
    });

    it('edits the card and the line when the title changes, without a ping', async () => {
      const h = serviceHarness();
      h.repo.seed(withLine);
      const outcome = await editAnnouncement(
        h.deps,
        withLine,
        { title: 'Fixed', body: 'Corrected' },
        h.member(AUTHOR_ID) as never,
      );
      expect(outcome.status).toBe('edited');
      expect(h.edit).toHaveBeenCalledTimes(2);
      const [cardId, card] = h.edit.mock.calls[0] as unknown as [string, Record<string, unknown>];
      expect(cardId).toBe('400000000000000002');
      expect(card.allowedMentions).toEqual({ parse: [] });
      expect(JSON.stringify(card.components)).not.toContain(`<@&${ROLE_ID}>`);
      expect(h.edit.mock.calls[1]).toEqual([
        '400000000000000001',
        {
          content: `<@&${ROLE_ID}> replies:announce.ping_line`,
          allowedMentions: { parse: [], roles: [ROLE_ID] },
        },
      ]);
    });

    it('leaves the line alone when only the body changes', async () => {
      const h = serviceHarness();
      h.repo.seed(withLine);
      await editAnnouncement(h.deps, withLine, { body: 'Corrected' }, h.member(AUTHOR_ID) as never);
      expect(h.edit).toHaveBeenCalledTimes(1);
      expect((h.edit.mock.calls[0] as unknown[])[0]).toBe('400000000000000002');
    });

    it('follows the first body line when there is no title', async () => {
      const h = serviceHarness();
      const untitled = { ...withLine, title: null, body: 'First line\nSecond line' };
      h.repo.seed(untitled);
      await editAnnouncement(
        h.deps,
        untitled,
        { body: 'First line\nChanged second line' },
        h.member(AUTHOR_ID) as never,
      );
      expect(h.edit).toHaveBeenCalledTimes(1);
      await editAnnouncement(
        h.deps,
        h.repo.posts.get('post-1') as never,
        { body: 'Other first line\nChanged second line' },
        h.member(AUTHOR_ID) as never,
      );
      expect(h.edit).toHaveBeenCalledTimes(3);
      expect((h.edit.mock.calls[2] as unknown[])[0]).toBe('400000000000000001');
    });

    it('keeps the edit when the line was deleted by hand', async () => {
      const h = serviceHarness();
      h.repo.seed(withLine);
      h.edit.mockResolvedValueOnce(undefined);
      h.edit.mockRejectedValueOnce(Object.assign(new Error('Unknown'), { code: 10008 }));
      const outcome = await editAnnouncement(
        h.deps,
        withLine,
        { title: 'Fixed' },
        h.member(AUTHOR_ID) as never,
      );
      expect(outcome.status).toBe('edited');
      expect(h.logger.error).not.toHaveBeenCalled();
    });

    it('logs and keeps the edit when the line cannot be edited for another reason', async () => {
      const h = serviceHarness();
      h.repo.seed(withLine);
      h.edit.mockResolvedValueOnce(undefined);
      h.edit.mockRejectedValueOnce(Object.assign(new Error('Missing'), { code: 50013 }));
      const outcome = await editAnnouncement(
        h.deps,
        withLine,
        { title: 'Fixed' },
        h.member(AUTHOR_ID) as never,
      );
      expect(outcome.status).toBe('edited');
      expect(h.logger.error).toHaveBeenCalled();
    });
  });

  it('edits a published card without pinging, leaving the ping line to its own message', async () => {
    const h = serviceHarness();
    const published = announcementFixture({
      status: 'published',
      roleId: ROLE_ID,
      messageId: '400000000000000001',
      publishedAt: NOW - 1000,
    });
    h.repo.seed(published);
    await editAnnouncement(h.deps, published, { title: 'Fixed' }, h.member(AUTHOR_ID) as never);
    expect(h.edit).toHaveBeenCalledTimes(1);
    const [, payload] = h.edit.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(JSON.stringify(payload.components)).not.toContain(`<@&${ROLE_ID}>`);
    expect(payload.allowedMentions).toEqual({ parse: [] });
  });

  it('reports a conflict when the post changed since the form opened', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ revision: 3 }));
    expect(
      await editAnnouncement(
        h.deps,
        announcementFixture({ revision: 2 }),
        { title: null, body: 'x' },
        h.member(AUTHOR_ID) as never,
      ),
    ).toEqual({ status: 'conflict' });
  });

  it('refuses a channel the editor cannot post in', async () => {
    const h = serviceHarness({ memberFlags: [PermissionFlagsBits.ViewChannel] });
    h.repo.seed(announcementFixture());
    expect(
      await editAnnouncement(
        h.deps,
        announcementFixture(),
        { title: null, body: 'x' },
        h.member(AUTHOR_ID) as never,
      ),
    ).toMatchObject({ status: 'refused', check: { failure: 'publisher_permissions' } });
  });
});

describe('pending post actions', () => {
  it('reschedules a missed post and replaces its job', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ status: 'missed' }));
    const moved = await rescheduleAnnouncement(h.deps, GUILD_ID, 'post-1', NOW + 3_600_000);
    expect(moved).toMatchObject({ status: 'scheduled', publishAt: NOW + 3_600_000 });
    expect(scheduled[0]?.when).toEqual(new Date(NOW + 3_600_000));
    expect(await rescheduleAnnouncement(h.deps, GUILD_ID, 'missing', NOW + 1)).toBeUndefined();
  });

  it('publishes a pending post now as the member who asked', async () => {
    const h = serviceHarness({ admins: ['staff'] });
    h.repo.seed(announcementFixture({ status: 'failed', failure: 'send_failed' }));
    const outcome = await publishPendingNow(h.deps, GUILD_ID, 'post-1', 'staff');
    expect(outcome.status).toBe('published');
    expect(h.repo.posts.get('post-1')?.publishedBy).toBe('staff');
    expect(await publishPendingNow(h.deps, GUILD_ID, 'post-1', 'staff')).toEqual({
      status: 'not_pending',
    });
  });

  it('cancels a scheduled post and its job', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ publishAt: NOW + 60_000 }));
    scheduleAnnouncement(h.deps, announcementFixture({ publishAt: NOW + 60_000 }));
    expect(await cancelAnnouncement(h.deps, GUILD_ID, 'post-1')).toBe(true);
    expect(scheduled[0]?.cancel).toHaveBeenCalled();
    expect(h.jobMap.has(announcementJobKey('post-1'))).toBe(false);
    expect(await cancelAnnouncement(h.deps, GUILD_ID, 'post-1')).toBe(false);
  });
});

describe('deletePublishedAnnouncement', () => {
  it('deletes the message and records the deletion', async () => {
    const h = serviceHarness();
    h.repo.seed(published);
    expect(await deletePublishedAnnouncement(h.deps, published)).toBe(true);
    expect(h.deleteMessage).toHaveBeenCalledWith('400000000000000001');
    expect(h.repo.posts.get('post-1')?.status).toBe('deleted');
  });

  it('deletes the ping line with the card', async () => {
    const h = serviceHarness();
    const withLine = {
      ...published,
      roleId: ROLE_ID,
      messageId: '400000000000000002',
      lineMessageId: '400000000000000001',
    };
    h.repo.seed(withLine);
    expect(await deletePublishedAnnouncement(h.deps, withLine)).toBe(true);
    expect(h.deleteMessage.mock.calls).toEqual([['400000000000000002'], ['400000000000000001']]);
    expect(h.repo.posts.get('post-1')?.status).toBe('deleted');
  });

  it('ignores a ping line someone already removed', async () => {
    const h = serviceHarness();
    const withLine = { ...published, roleId: ROLE_ID, lineMessageId: '400000000000000009' };
    h.repo.seed(withLine);
    h.deleteMessage.mockResolvedValueOnce(undefined);
    h.deleteMessage.mockRejectedValueOnce(Object.assign(new Error('Unknown'), { code: 10008 }));
    expect(await deletePublishedAnnouncement(h.deps, withLine)).toBe(true);
    expect(h.repo.posts.get('post-1')?.status).toBe('deleted');
  });

  it('deletes only the card of a post that has no line', async () => {
    const h = serviceHarness();
    h.repo.seed({ ...published, roleId: ROLE_ID });
    expect(await deletePublishedAnnouncement(h.deps, { ...published, roleId: ROLE_ID })).toBe(true);
    expect(h.deleteMessage).toHaveBeenCalledTimes(1);
  });

  it('treats a message someone already removed as deleted', async () => {
    const h = serviceHarness();
    h.deleteMessage.mockRejectedValueOnce(Object.assign(new Error('Unknown'), { code: 10008 }));
    h.repo.seed(published);
    expect(await deletePublishedAnnouncement(h.deps, published)).toBe(true);
  });

  it('propagates other Discord refusals and keeps the record', async () => {
    const h = serviceHarness();
    h.deleteMessage.mockRejectedValueOnce(Object.assign(new Error('Missing'), { code: 50013 }));
    h.repo.seed(published);
    await expect(deletePublishedAnnouncement(h.deps, published)).rejects.toThrow('Missing');
    expect(h.repo.posts.get('post-1')?.status).toBe('published');
  });
});

describe('listManageable', () => {
  it('orders pending posts by time before recent publications, newest first', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ id: 'later', publishAt: NOW + 2000 }));
    h.repo.seed(announcementFixture({ id: 'sooner', publishAt: NOW + 1000 }));
    h.repo.seed(announcementFixture({ id: 'old', status: 'published', publishedAt: NOW - 5000 }));
    h.repo.seed(announcementFixture({ id: 'new', status: 'published', publishedAt: NOW - 10 }));
    h.repo.seed(
      announcementFixture({
        id: 'expired',
        status: 'published',
        publishedAt: NOW - MANAGE_PUBLISHED_WINDOW_MS - 1,
      }),
    );
    expect((await listManageable(h.deps, GUILD_ID)).map((post) => post.id)).toEqual([
      'sooner',
      'later',
      'new',
      'old',
    ]);
  });
});
