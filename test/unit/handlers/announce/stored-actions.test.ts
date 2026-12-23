import { PermissionFlagsBits, type ModalBuilder } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduled } from '../../../helpers/fake-node-schedule';

import { handleAnnounceInteraction } from '../../../../src/handlers/announce-shared/interaction';
import { announceId } from '../../../../src/handlers/announce-shared/custom-id';
import { ok } from '../../../../src/core/result';
import { ANNOUNCEMENT_BODY_MAX } from '../../../../src/persistence/schemas/announcement.schema';
import { announcementFixture, CHANNEL_ID, ROLE_ID } from '../../../fixtures/announcement';
import { handlerHarness, json } from './harness';

vi.mock(
  'node-schedule',
  async () => (await import('../../../helpers/fake-node-schedule')).fakeNodeSchedule,
);

afterEach(() => {
  scheduled.length = 0;
});

type Harness = ReturnType<typeof handlerHarness>;

const future = Date.now() + 60 * 60 * 1000;
const published = announcementFixture({
  status: 'published',
  messageId: '400000000000000001',
  publishedAt: Date.now() - 1000,
  publishAt: Date.now() - 1000,
});

/** Press a button that opens a stored-post form and return the form's custom ID. */
const openForm = async (h: Harness, action: 's_edit' | 's_time'): Promise<string> => {
  await handleAnnounceInteraction(h.button(announceId(action, 'post-1')), h.bot);
  return (h.last().modals[0] as ModalBuilder).toJSON().custom_id;
};

const submitEdit = async (
  h: Harness,
  customId: string,
  text: Record<string, string>,
  resources?: Record<string, string[]>,
): Promise<string> => {
  await handleAnnounceInteraction(
    h.modal(
      customId,
      { text, ...(resources === undefined ? {} : { resources }) },
      { messageId: 'preview-1' },
    ),
    h.bot,
  );
  return json(h.last().editReplies[0]);
};

describe('stored post edit form', () => {
  const pending = () => announcementFixture({ publishAt: future });

  it.each([
    ['an empty body', { title: 'T', body: '  ' }, 'body_empty'],
    [
      'an oversized body',
      { title: 'T', body: 'x'.repeat(ANNOUNCEMENT_BODY_MAX + 1) },
      'body_too_long',
    ],
    ['an oversized title', { title: 'T'.repeat(300), body: 'ok' }, 'title_too_long'],
  ])('explains %s without changing the post', async (_name, text, problem) => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_edit');
    const shown = await submitEdit(h, form, text, { channel: [CHANNEL_ID], role: [] });
    expect(shown).toContain(`replies:announce.problem.${problem}`);
    expect(h.repo.posts.get('post-1')).toMatchObject({ body: 'The server restarts tonight.' });
  });

  it('asks for a channel when the form is submitted without one', async () => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_edit');
    const shown = await submitEdit(h, form, { title: 'T', body: 'New' }, { channel: [], role: [] });
    expect(shown).toContain('replies:announce.problem.no_channel');
    expect(h.repo.posts.get('post-1')?.revision).toBe(0);
  });

  it('refuses to move a post into a channel where announcements are switched off', async () => {
    const h = handlerHarness({ enabled: false });
    h.repo.seed(pending());
    const form = await openForm(h, 's_edit');
    const shown = await submitEdit(
      h,
      form,
      { title: 'T', body: 'New' },
      { channel: [CHANNEL_ID], role: [] },
    );
    expect(shown).toContain('replies:announce.failure.feature_disabled');
    expect(h.repo.posts.get('post-1')?.body).toBe('The server restarts tonight.');
  });

  it('saves a new body, channel and role and bumps the revision', async () => {
    const h = handlerHarness({ memberGuildFlags: [PermissionFlagsBits.MentionEveryone] });
    h.repo.seed(pending());
    const form = await openForm(h, 's_edit');
    const shown = await submitEdit(
      h,
      form,
      { title: 'New title', body: 'New body' },
      { channel: [CHANNEL_ID], role: [ROLE_ID] },
    );
    expect(shown).toContain('replies:announce.notice.edited');
    expect(h.repo.posts.get('post-1')).toMatchObject({
      title: 'New title',
      body: 'New body',
      channelId: CHANNEL_ID,
      roleId: ROLE_ID,
      revision: 1,
    });
  });

  it('names the role problem when the chosen role cannot be pinged', async () => {
    const h = handlerHarness({ roleMentionable: false });
    h.repo.seed(pending());
    const form = await openForm(h, 's_edit');
    const shown = await submitEdit(
      h,
      form,
      { title: 'T', body: 'New' },
      { channel: [CHANNEL_ID], role: [ROLE_ID] },
    );
    expect(shown).toContain('replies:announce.failure.role_not_mentionable');
    expect(h.repo.posts.get('post-1')?.roleId).toBeNull();
  });

  it('refuses an in-place edit when the bot lost access to the channel', async () => {
    const h = handlerHarness({ botFlags: [] });
    h.repo.seed({ ...published, roleId: ROLE_ID });
    const form = await openForm(h, 's_edit');
    const shown = await submitEdit(h, form, { title: 'T', body: 'New' });
    expect(shown).toContain('replies:announce.failure.');
    expect(shown).toContain(ROLE_ID);
    expect(h.repo.posts.get('post-1')?.body).toBe('The server restarts tonight.');
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('reports a conflict when an in-place edit loses the revision race', async () => {
    const h = handlerHarness();
    h.repo.seed(published);
    const form = await openForm(h, 's_edit');
    vi.spyOn(h.repo, 'updateContent').mockResolvedValueOnce(ok(undefined));
    const shown = await submitEdit(h, form, { title: 'T', body: 'New' });
    expect(shown).toContain('replies:announce.notice.conflict');
  });

  it('does not accept a form ID replayed as a button press', async () => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_edit');
    await handleAnnounceInteraction(h.button(form), h.bot);
    expect(h.last().followUps[0]?.content).toBe('replies:announce.invalid');
    expect(h.repo.posts.get('post-1')?.revision).toBe(0);
  });
});

describe('stored post time form', () => {
  const pending = () => announcementFixture({ status: 'missed', publishAt: 1_000_000 });
  const at = (offsetMs: number) => {
    const date = new Date(Date.now() + offsetMs + 8 * 3_600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  };
  const submit = async (h: Harness, form: string, time: string): Promise<string> =>
    submitEdit(h, form, { time });

  it.each([
    ['a blank time', '', 'time_invalid'],
    ['text that is not a time', 'tomorrow', 'time_invalid'],
    ['a time past the scheduling horizon', '2999-01-01 10:00', 'time_too_far'],
  ])('rejects %s', async (_name, time, problem) => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_time');
    expect(await submit(h, form, time)).toContain(`replies:announce.problem.${problem}`);
    expect(h.repo.posts.get('post-1')?.status).toBe('missed');
  });

  it('moves a pending post to the new time and schedules it', async () => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_time');
    const shown = await submit(h, form, at(2 * 3_600_000));
    expect(shown).toContain('replies:announce.notice.rescheduled');
    expect(h.repo.posts.get('post-1')).toMatchObject({ status: 'scheduled' });
    expect(h.repo.posts.get('post-1')!.publishAt).toBeGreaterThan(Date.now());
  });

  it('says the post is no longer pending when it was cancelled meanwhile', async () => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_time');
    h.repo.seed({ ...pending(), status: 'cancelled' });
    const shown = await submit(h, form, at(2 * 3_600_000));
    expect(shown).toContain('replies:announce.notice.not_pending');
    expect(h.repo.posts.get('post-1')?.status).toBe('cancelled');
  });

  it('rejects a time form issued before the post changed', async () => {
    const h = handlerHarness();
    h.repo.seed(pending());
    const form = await openForm(h, 's_time');
    h.repo.seed({ ...pending(), revision: 3 });
    const shown = await submit(h, form, at(2 * 3_600_000));
    expect(shown).toContain('replies:announce.notice.conflict');
    expect(h.repo.posts.get('post-1')?.status).toBe('missed');
  });
});

describe('stored post buttons', () => {
  it('reports a post that was removed', async () => {
    const h = handlerHarness();
    await handleAnnounceInteraction(h.button(announceId('s_del', 'post-1')), h.bot);
    expect(h.last().followUps[0]?.content).toBe('replies:announce.notice.gone');
  });

  it.each(['s_edit', 's_time'] as const)(
    'refuses to open the %s form for a post that can no longer be changed',
    async (action) => {
      const h = handlerHarness();
      h.repo.seed(announcementFixture({ status: 'cancelled' }));
      await handleAnnounceInteraction(h.button(announceId(action, 'post-1')), h.bot);
      expect(h.last().modals).toEqual([]);
      expect(h.last().replies[0]?.content).toBe('replies:announce.notice.not_pending');
    },
  );

  it('refuses the time form for a published post', async () => {
    const h = handlerHarness();
    h.repo.seed(published);
    await handleAnnounceInteraction(h.button(announceId('s_time', 'post-1')), h.bot);
    expect(h.last().modals).toEqual([]);
    expect(h.last().replies[0]?.content).toBe('replies:announce.notice.not_pending');
  });

  it('does not publish a post that is no longer pending', async () => {
    const h = handlerHarness();
    h.repo.seed(published);
    await handleAnnounceInteraction(h.button(announceId('s_now', 'post-1')), h.bot);
    expect(h.send).not.toHaveBeenCalled();
    expect(json(h.last().editReplies[0])).toContain('replies:announce.notice.not_pending');
  });

  it('explains why a post cannot go out right now', async () => {
    const h = handlerHarness({ botFlags: [] });
    h.repo.seed(announcementFixture({ status: 'failed' }));
    await handleAnnounceInteraction(h.button(announceId('s_now', 'post-1')), h.bot);
    expect(h.send).not.toHaveBeenCalled();
    expect(json(h.last().editReplies[0])).toContain('replies:announce.failure.');
  });

  it('reports a cancel or delete that found nothing to change', async () => {
    const scheduledPost = handlerHarness();
    scheduledPost.repo.seed(announcementFixture({ publishAt: future }));
    vi.spyOn(scheduledPost.repo, 'cancel').mockResolvedValueOnce(ok(false));
    await handleAnnounceInteraction(
      scheduledPost.button(announceId('s_del_yes', 'post-1')),
      scheduledPost.bot,
    );
    expect(json(scheduledPost.last().editReplies[0])).toContain(
      'replies:announce.notice.not_pending',
    );

    const livePost = handlerHarness();
    livePost.repo.seed(published);
    vi.spyOn(livePost.repo, 'markDeleted').mockResolvedValueOnce(ok(false));
    await handleAnnounceInteraction(
      livePost.button(announceId('s_del_yes', 'post-1')),
      livePost.bot,
    );
    expect(json(livePost.last().editReplies[0])).toContain('replies:announce.notice.not_pending');
  });
});
