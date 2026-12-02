/* eslint-disable import-x/first */
import type { ModalBuilder } from 'discord.js';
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

import announce from '../../../../src/handlers/commands/announce';
import { handleAnnounceInteraction } from '../../../../src/handlers/announce-panel/interaction';
import {
  componentCountOf,
  MESSAGE_COMPONENT_LIMIT,
  MESSAGE_TEXT_LIMIT,
  textLengthOf,
  type TopLevelComponent,
} from '../../../../src/application/announcement/render';
import { announceId } from '../../../../src/handlers/announce-panel/custom-id';
import { announcementFixture, CHANNEL_ID } from '../../../fixtures/announcement';
import { I18NextTranslator } from '../../../../src/core/i18n/i18next-translator';
import enCommands from '../../../../src/i18n/locales/en/commands.json';
import enErrors from '../../../../src/i18n/locales/en/errors.json';
import enReplies from '../../../../src/i18n/locales/en/replies.json';
import zhCommands from '../../../../src/i18n/locales/zh-TW/commands.json';
import zhErrors from '../../../../src/i18n/locales/zh-TW/errors.json';
import zhReplies from '../../../../src/i18n/locales/zh-TW/replies.json';
import { componentsOf, handlerHarness, json, textOf } from './harness';

afterEach(() => {
  scheduled.length = 0;
});

const future = Date.now() + 60 * 60 * 1000;
const published = announcementFixture({
  status: 'published',
  messageId: '400000000000000001',
  publishedAt: Date.now() - 1000,
  publishAt: Date.now() - 1000,
});

describe('actions on a stored post', () => {
  it('asks before deleting a published post, then deletes its message', async () => {
    const h = handlerHarness();
    h.repo.seed(published);
    await handleAnnounceInteraction(h.button(announceId('s_del', 'post-1')), h.bot);
    expect(json(h.last().editReplies[0])).toContain('replies:announce.confirm.delete');
    expect(h.deleteMessage).not.toHaveBeenCalled();
    await handleAnnounceInteraction(h.button(announceId('s_del_yes', 'post-1')), h.bot);
    expect(h.deleteMessage).toHaveBeenCalledWith('400000000000000001');
    expect(json(h.last().editReplies[0])).toContain('replies:announce.notice.deleted');
    expect(h.repo.posts.get('post-1')?.status).toBe('deleted');
  });

  it('cancels a scheduled post after confirmation', async () => {
    const h = handlerHarness();
    h.repo.seed(announcementFixture({ publishAt: future }));
    await handleAnnounceInteraction(h.button(announceId('s_del', 'post-1')), h.bot);
    expect(json(h.last().editReplies[0])).toContain('replies:announce.confirm.cancel');
    await handleAnnounceInteraction(h.button(announceId('s_del_no', 'post-1')), h.bot);
    expect(h.repo.posts.get('post-1')?.status).toBe('scheduled');
    await handleAnnounceInteraction(h.button(announceId('s_del_yes', 'post-1')), h.bot);
    expect(h.repo.posts.get('post-1')?.status).toBe('cancelled');
  });

  it('edits a published post in place through a nonce-bound form', async () => {
    const h = handlerHarness();
    h.repo.seed(published);
    await handleAnnounceInteraction(h.button(announceId('s_edit', 'post-1')), h.bot);
    const modal = (h.last().modals[0] as ModalBuilder).toJSON();
    expect(modal.components).toHaveLength(2);
    await handleAnnounceInteraction(
      h.modal(
        announceId('s_edit_submit', 'post-1', { kind: 'card' }, 'forged'),
        { text: { title: 'x', body: 'y' } },
        { messageId: 'preview-1' },
      ),
      h.bot,
    );
    expect(h.last().followUps[0]?.content).toBe('replies:announce.expired');
    await handleAnnounceInteraction(
      h.modal(
        modal.custom_id,
        { text: { title: 'Fixed', body: 'Corrected' } },
        { messageId: 'preview-1' },
      ),
      h.bot,
    );
    expect(h.edit).toHaveBeenCalledTimes(1);
    expect(json(h.last().editReplies[0])).toContain('replies:announce.notice.edited');
    expect(h.repo.posts.get('post-1')).toMatchObject({ title: 'Fixed', body: 'Corrected' });
  });

  it('refuses a stale edit form after someone else changed the post', async () => {
    const h = handlerHarness();
    h.repo.seed(announcementFixture({ publishAt: future }));
    await handleAnnounceInteraction(h.button(announceId('s_edit', 'post-1')), h.bot);
    const form = (h.last().modals[0] as ModalBuilder).toJSON();
    expect(form.components).toHaveLength(4);
    h.repo.seed(announcementFixture({ publishAt: future, revision: 5 }));
    await handleAnnounceInteraction(
      h.modal(
        form.custom_id,
        { text: { title: '', body: 'New' }, resources: { channel: [CHANNEL_ID], role: [] } },
        { messageId: 'preview-1' },
      ),
      h.bot,
    );
    expect(json(h.last().editReplies[0])).toContain('replies:announce.notice.conflict');
    expect(h.repo.posts.get('post-1')?.body).toBe('The server restarts tonight.');
  });

  it('reschedules a pending post and refuses a past time', async () => {
    const h = handlerHarness();
    h.repo.seed(announcementFixture({ status: 'missed' }));
    await handleAnnounceInteraction(h.button(announceId('s_time', 'post-1')), h.bot);
    const first = (h.last().modals[0] as ModalBuilder).toJSON().custom_id;
    await handleAnnounceInteraction(
      h.modal(first, { text: { time: '2020-01-01 10:00' } }, { messageId: 'preview-1' }),
      h.bot,
    );
    expect(json(h.last().editReplies[0])).toContain('replies:announce.problem.time_past');
    expect(h.repo.posts.get('post-1')?.status).toBe('missed');
  });

  it('publishes a failed post now as the member who pressed the button', async () => {
    const h = handlerHarness({ admins: ['200000000000000001', 'staff'] });
    h.repo.seed(announcementFixture({ status: 'failed', failure: 'send_failed' }));
    await handleAnnounceInteraction(h.button(announceId('s_now', 'post-1'), 'staff'), h.bot);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.repo.posts.get('post-1')).toMatchObject({ status: 'published', publishedBy: 'staff' });
    expect(json(h.last().editReplies[0])).toContain('replies:announce.notice.published');
  });

  it('rechecks authority on every action', async () => {
    const h = handlerHarness({ admins: [] });
    h.repo.seed(announcementFixture({ status: 'failed' }));
    await handleAnnounceInteraction(h.button(announceId('s_now', 'post-1')), h.bot);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.last().followUps[0]?.content).toBe('replies:announce.forbidden');
  });
});

describe('/announce manage', () => {
  const seedMany = (h: ReturnType<typeof handlerHarness>, count: number): void => {
    for (let index = 0; index < count; index += 1)
      h.repo.seed(
        announcementFixture({
          id: `post-${index}`,
          title: 'T'.repeat(100),
          body: 'B'.repeat(3000),
          roleId: '300000000000000001',
          publishAt: future + index * 60_000,
        }),
      );
  };

  it('lists ten posts a page within Discord limits and pages forward', async () => {
    const h = handlerHarness();
    seedMany(h, 12);
    await new announce().execute(h.command('manage'), h.bot);
    const first = h.last().editReplies[0] as { components: TopLevelComponent[] };
    expect(textOf(first)).toContain('"page":1,"pages":2,"total":12');
    const select = componentsOf(first).find((component) => component.type === 3);
    expect((select?.options as unknown[]).length).toBe(10);
    await handleAnnounceInteraction(
      h.button(announceId('m_page', '1'), undefined, 'panel-1'),
      h.bot,
    );
    expect(textOf(h.last().editReplies[0])).toContain('"page":2,"pages":2,"total":12');
  });

  it.each(['zh-TW', 'en'] as const)(
    'shows the chosen post with its controls within the limits in %s',
    async (locale) => {
      const catalogs = await I18NextTranslator.create({
        en: { commands: enCommands, replies: enReplies, errors: enErrors },
        'zh-TW': { commands: zhCommands, replies: zhReplies, errors: zhErrors },
      });
      const translator = {
        ...catalogs,
        t: (key: string, params?: Record<string, unknown>) =>
          catalogs.t(key, params as never, locale),
      } as never;
      const h = handlerHarness({ translator });
      seedMany(h, 12);
      await handleAnnounceInteraction(h.select(announceId('m_pick', '0'), ['post-3']), h.bot);
      const payload = h.last().editReplies[0] as { components: TopLevelComponent[] };
      expect(payload.components).toHaveLength(2);
      expect(textLengthOf(payload.components)).toBeLessThanOrEqual(MESSAGE_TEXT_LIMIT);
      expect(componentCountOf(payload.components)).toBeLessThanOrEqual(MESSAGE_COMPONENT_LIMIT);
      const actions = componentsOf(payload)
        .map((component) => String(component.custom_id ?? ''))
        .filter((id) => id.includes('|post-3|m0|'));
      expect(actions.map((id) => id.split('|')[1])).toEqual(['s_edit', 's_time', 's_now', 's_del']);
    },
  );

  it('says when there is nothing to manage', async () => {
    const h = handlerHarness();
    await new announce().execute(h.command('manage'), h.bot);
    expect(json(h.last().editReplies[0])).toContain('replies:announce.manage.empty');
  });

  it('refuses members who may not publish', async () => {
    const h = handlerHarness({ admins: [] });
    await new announce().execute(h.command('manage'), h.bot);
    expect(h.last().editReplies[0]).toMatchObject({ content: 'replies:announce.forbidden' });
  });
});
