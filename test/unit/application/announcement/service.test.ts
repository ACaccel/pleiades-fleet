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

const sentPayload = (send: ReturnType<typeof vi.fn>, index = 0): Record<string, unknown> =>
  (send.mock.calls[index] as unknown[])[0] as Record<string, unknown>;

describe('publishAnnouncement', () => {
  it('pings through a plain-text line, then posts the card without any ping', async () => {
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
    expect(h.send).toHaveBeenCalledTimes(2);
    const line = sentPayload(h.send, 0);
    expect(line).toEqual({
      content: `<@&${ROLE_ID}> replies:announce.ping_line`,
      allowedMentions: { parse: [], roles: [ROLE_ID] },
    });
    const card = sentPayload(h.send, 1);
    expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    expect(card.allowedMentions).toEqual({ parse: [] });
    expect(card).not.toHaveProperty('content');
    expect(JSON.stringify(card.components)).not.toContain(`<@&${ROLE_ID}>`);
    expect(JSON.stringify(card.components)).toContain('attachment://announcement.png');
    expect(card.files).toHaveLength(1);
    expect(line).not.toHaveProperty('files');
    const stored = h.repo.posts.get('post-1');
    expect(stored).toMatchObject({
      status: 'published',
      lineMessageId: '400000000000000001',
      messageId: '400000000000000002',
      publishedBy: AUTHOR_ID,
      publishedAt: NOW,
    });
    expect(stored?.imageData).toBeUndefined();
  });

  it('posts only the card, with no ping, when the post has no role', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture());
    expect((await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).status).toBe('published');
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(sentPayload(h.send).allowedMentions).toEqual({ parse: [] });
    const stored = h.repo.posts.get('post-1');
    expect(stored).toMatchObject({ messageId: '400000000000000001' });
    expect(stored).not.toHaveProperty('lineMessageId');
  });

  it('deletes the line and records the failure when the card cannot be sent', async () => {
    const h = serviceHarness();
    h.send.mockImplementationOnce(async () => ({ id: 'line-1' }) as never);
    h.send.mockRejectedValueOnce(new Error('Invalid Form Body'));
    h.repo.seed(announcementFixture({ roleId: ROLE_ID }));
    expect(await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).toMatchObject({
      status: 'failed',
      failure: 'send_failed',
    });
    expect(h.deleteMessage).toHaveBeenCalledWith('line-1');
    expect(h.repo.posts.get('post-1')).toMatchObject({ status: 'failed', failure: 'send_failed' });
  });

  it('still records the card failure when the line cannot be taken back', async () => {
    const h = serviceHarness();
    h.send.mockImplementationOnce(async () => ({ id: 'line-1' }) as never);
    h.send.mockRejectedValueOnce(new Error('Invalid Form Body'));
    h.deleteMessage.mockRejectedValueOnce(new Error('Missing Permissions'));
    h.repo.seed(announcementFixture({ roleId: ROLE_ID }));
    expect(await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).toMatchObject({
      status: 'failed',
      failure: 'send_failed',
    });
    expect(h.logger.error).toHaveBeenCalledTimes(2);
  });

  it('sends no card when the line itself cannot be sent', async () => {
    const h = serviceHarness();
    h.send.mockRejectedValueOnce(new Error('Missing Access'));
    h.repo.seed(announcementFixture({ roleId: ROLE_ID }));
    expect(await publishAnnouncement(h.deps, GUILD_ID, 'post-1')).toMatchObject({
      status: 'failed',
      failure: 'send_failed',
    });
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.deleteMessage).not.toHaveBeenCalled();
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

  it('publishes a post due now with a role as a line and a card', async () => {
    const h = serviceHarness();
    const { outcome } = await createAnnouncement(
      h.deps,
      { ...input, roleId: ROLE_ID, publishAt: NOW },
      AUTHOR_ID,
    );
    expect(outcome?.status).toBe('published');
    expect(h.send).toHaveBeenCalledTimes(2);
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

  it('publishes an overdue post with a role as a line and a card, like a direct publish', async () => {
    const h = serviceHarness();
    h.repo.seed(announcementFixture({ roleId: ROLE_ID, publishAt: NOW - 1000 }));
    await rebootAnnouncements(h.deps);
    await vi.waitFor(() => expect(h.repo.posts.get('post-1')?.status).toBe('published'));
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(sentPayload(h.send, 0)).toMatchObject({
      allowedMentions: { parse: [], roles: [ROLE_ID] },
    });
    expect(sentPayload(h.send, 1).allowedMentions).toEqual({ parse: [] });
    expect(h.repo.posts.get('post-1')).toMatchObject({
      lineMessageId: '400000000000000001',
      messageId: '400000000000000002',
    });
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
