import { MessageFlags, type ModalBuilder } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduled } from '../../../helpers/fake-node-schedule';

import announce from '../../../../src/handlers/commands/announce';
import Button from '../../../../src/handlers/buttons/announce';
import Modal from '../../../../src/handlers/modals/announce';
import Select from '../../../../src/handlers/select-menus/announce';
import { announceId } from '../../../../src/handlers/announce-shared/custom-id';
import { announcementFixture, CHANNEL_ID } from '../../../fixtures/announcement';
import { componentsOf, handlerHarness, json, textOf } from './harness';

vi.mock(
  'node-schedule',
  async () => (await import('../../../helpers/fake-node-schedule')).fakeNodeSchedule,
);

afterEach(() => {
  scheduled.length = 0;
});

const scheduledPost = announcementFixture({ publishAt: Date.now() + 60 * 60 * 1000 });

/** The notice a component answers with, whether it replied or followed up. */
const notice = (h: ReturnType<typeof handlerHarness>) =>
  h.last().replies[0] ?? h.last().followUps[0];

describe('announce button entry point', () => {
  it('pages the manage list through the real panel controller', async () => {
    const h = handlerHarness();
    h.repo.seed(scheduledPost);

    await new Button().execute(h.button(announceId('m_page', '0'), undefined, 'panel-1'), h.bot);

    expect(textOf(h.last().editReplies[0])).toContain('"page":1,"pages":1,"total":1');
  });

  it('answers an unusable custom id privately instead of throwing', async () => {
    const h = handlerHarness();

    await new Button().execute(h.button('announce|nonsense'), h.bot);

    expect(notice(h)).toMatchObject({
      content: 'replies:announce.invalid',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('refuses a member who may not publish', async () => {
    const h = handlerHarness({ admins: [] });

    await new Button().execute(h.button(announceId('m_page', '0')), h.bot);

    expect(notice(h)).toMatchObject({
      content: 'replies:announce.forbidden',
      flags: MessageFlags.Ephemeral,
    });
  });
});

describe('announce select-menu entry point', () => {
  it('opens the picked post with its stored-post controls', async () => {
    const h = handlerHarness();
    h.repo.seed(scheduledPost);

    await new Select().execute(h.select(announceId('m_pick', '0'), ['post-1']), h.bot);

    const actions = componentsOf(h.last().editReplies[0])
      .map((component) => String(component.custom_id ?? ''))
      .filter((id) => id.includes('|post-1|m0|'));
    expect(actions.map((id) => id.split('|')[1])).toEqual(['s_edit', 's_time', 's_now', 's_del']);
  });

  it('answers an unusable custom id privately instead of throwing', async () => {
    const h = handlerHarness();

    await new Select().execute(h.select('announce|nonsense', ['post-1']), h.bot);

    expect(notice(h)?.content).toBe('replies:announce.invalid');
  });

  it('refuses a member who may not publish', async () => {
    const h = handlerHarness({ admins: [] });
    h.repo.seed(scheduledPost);

    await new Select().execute(h.select(announceId('m_pick', '0'), ['post-1']), h.bot);

    expect(notice(h)?.content).toBe('replies:announce.forbidden');
  });
});

describe('announce modal entry point', () => {
  it('turns a submitted draft form into a private preview', async () => {
    const h = handlerHarness();
    await new announce().execute(h.command('create'), h.bot);
    const formId = (h.last().modals[0] as ModalBuilder).toJSON().custom_id;

    await new Modal().execute(
      h.modal(formId, {
        text: { title: 'Maintenance', body: 'Restarting at 20:00.', time: '' },
        resources: { channel: [CHANNEL_ID], role: [] },
      }),
      h.bot,
    );

    expect(h.last().defers[0]?.flags).toBe(MessageFlags.Ephemeral);
    expect(json(h.last().editReplies[0])).toContain('Restarting at 20:00.');
  });

  it('answers an unusable custom id privately instead of throwing', async () => {
    const h = handlerHarness();

    await new Modal().execute(h.modal('announce|nonsense', {}), h.bot);

    expect(notice(h)?.content).toBe('replies:announce.invalid');
  });
});
