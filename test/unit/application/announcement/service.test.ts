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
  announcementJobKey,
  createAnnouncement,
  LATE_PUBLISH_WINDOW_MS,
  publishAnnouncement,
  rebootAnnouncements,
} from '../../../../src/application/announcement/service';
import {
  announcementFixture,
  AUTHOR_ID,
  CHANNEL_ID,
  GUILD_ID,
  ROLE_ID,
} from '../../../fixtures/announcement';
import { NOW, serviceHarness } from './harness';

afterEach(() => {
  scheduled.length = 0;
});

const sentPayload = (send: ReturnType<typeof vi.fn>): Record<string, unknown> =>
  (send.mock.calls[0] as unknown[])[0] as Record<string, unknown>;

describe('publishAnnouncement', () => {
  it('posts a Components V2 message that pings only the chosen role and uploads the image', async () => {
    const h = serviceHarness();
    h.repo.seed({
      ...announcementFixture({
        roleId: ROLE_ID,
        image: { name: 'announcement.png', contentType: 'image/png', size: 3 },
      }),
      imageData: Buffer.from([1, 2, 3]),
    });
    const outcome = await publishAnnouncement(h.deps, GUILD_ID, 'post-1');
    expect(outcome.status).toBe('published');
    const payload = sentPayload(h.send);
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.allowedMentions).toEqual({ parse: [], roles: [ROLE_ID] });
    expect(JSON.stringify(payload.components)).toContain('attachment://announcement.png');
    expect(payload.files).toHaveLength(1);
    const stored = h.repo.posts.get('post-1');
    expect(stored).toMatchObject({
      status: 'published',
      messageId: '400000000000000001',
      publishedBy: AUTHOR_ID,
      publishedAt: NOW,
    });
    expect(stored?.imageData).toBeUndefined();
  });

  it('publishes once when a timer and a recovery race for the same post', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture());
    const outcomes = await Promise.all([
      publishAnnouncement(h.deps, GUILD_ID, 'post-1'),
      publishAnnouncement(h.deps, GUILD_ID, 'post-1'),
    ]);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['not_pending', 'published']);
  });

  it.each([
    ['bot_permissions', { botFlags: [PermissionFlagsBits.ViewChannel] }, { missing: ['send'] }],
    ['publisher_permissions', { memberFlags: [PermissionFlagsBits.ViewChannel] }, {}],
    ['publisher_unavailable', { departed: [AUTHOR_ID] }, {}],
    ['publisher_unauthorized', { admins: [] }, {}],
    ['feature_disabled', { enabled: false }, {}],
  ] as const)('fails as %s without posting', async (failure, options, extra) => {
    const h = serviceHarness(options);
    h.repo.seed(announcementFixture());
    const outcome = await publishAnnouncement(h.deps, GUILD_ID, 'post-1');
    expect(outcome).toMatchObject({ status: 'failed', failure, ...extra });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.repo.posts.get('post-1')).toMatchObject({ status: 'failed', failure });
  });

  it('refuses a role that is not mentionable unless the bot may mention everyone', async () => {
    const h = serviceHarness({ roleMentionable: false });
    h.repo.seed(announcementFixture({ roleId: ROLE_ID }));
    expect(await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).toMatchObject({
      status: 'failed',
      failure: 'role_not_mentionable',
      subject: 'bot',
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('requires Attach Files only when the post has an image', async () => {
    const flags = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    const h = serviceHarness({ botFlags: flags });
    h.repo.seed({
      ...announcementFixture({ image: { name: 'a.png', contentType: 'image/png', size: 1 } }),
      imageData: Buffer.from([1]),
    });
    expect(await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).toMatchObject({
      failure: 'bot_permissions',
      missing: ['attach'],
    });
    const plain = serviceHarness({ botFlags: flags });
    plain.repo.seed(announcementFixture());
    expect((await publishAnnouncement(plain.deps, GUILD_ID, 'post-1')).status).toBe('published');
  });

  it('records a Discord refusal as send_failed', async () => {
    const h = serviceHarness();
    h.send.mockRejectedValueOnce(new Error('Missing Access'));
    h.repo.seed(announcementFixture());
    expect(await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).toMatchObject({
      status: 'failed',
      failure: 'send_failed',
    });
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe('createAnnouncement', () => {
  const input = {
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    authorId: AUTHOR_ID,
    title: null,
    body: 'Hello',
    roleId: null,
    accent: 'success' as const,
    showAuthor: false,
    image: null,
  };

  it('publishes at once when the time is now', async () => {
    const h = serviceHarness();
    const { outcome } = await createAnnouncement(h.deps, { ...input, publishAt: NOW }, AUTHOR_ID);
    expect(outcome?.status).toBe('published');
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('schedules a future post at its publish time', async () => {
    const h = serviceHarness();
    const { announcement, outcome } = await createAnnouncement(
      h.deps,
      { ...input, publishAt: NOW + 60_000 },
      AUTHOR_ID,
    );
    expect(outcome).toBeUndefined();
    expect(h.send).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.when).toEqual(new Date(NOW + 60_000));
    expect(h.jobMap.has(announcementJobKey(announcement.id))).toBe(true);
    scheduled[0]?.run();
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
  });
});

describe('rebootAnnouncements', () => {
  it('publishes posts overdue by at most a day and marks older ones missed', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ id: 'late', publishAt: NOW - LATE_PUBLISH_WINDOW_MS }));
    h.repo.seed(announcementFixture({ id: 'stale', publishAt: NOW - LATE_PUBLISH_WINDOW_MS - 1 }));
    h.repo.seed(announcementFixture({ id: 'future', publishAt: NOW + 60_000 }));
    await rebootAnnouncements(h.deps);
    await vi.waitFor(() => expect(h.repo.posts.get('late')?.status).toBe('published'));
    expect(h.repo.posts.get('stale')?.status).toBe('missed');
    expect(h.repo.posts.get('future')?.status).toBe('scheduled');
    expect(scheduled.map((job) => job.when)).toEqual([new Date(NOW + 60_000)]);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('fails posts an earlier process claimed instead of posting them twice', async () => {
    const h = serviceHarness();
    h.repo.seed({ ...announcementFixture(), status: 'publishing' });
    await rebootAnnouncements(h.deps, GUILD_ID);
    expect(h.repo.posts.get('post-1')).toMatchObject({ status: 'failed', failure: 'interrupted' });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('does not post again when a recovery follows a finished publish', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ publishAt: NOW - 1000 }));
    await publishAnnouncement(h.deps, GUILD_ID, 'post-1');
    await rebootAnnouncements(h.deps, GUILD_ID);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('logs and skips a guild whose database read fails', async () => {
    const h = serviceHarness();
    vi.spyOn(h.repo, 'failInterrupted').mockRejectedValue(new Error('down'));
    await rebootAnnouncements(h.deps, GUILD_ID);
    expect(h.logger.error).toHaveBeenCalled();
  });
});
