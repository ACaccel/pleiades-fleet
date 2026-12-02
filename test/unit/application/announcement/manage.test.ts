/* eslint-disable import/first */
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
