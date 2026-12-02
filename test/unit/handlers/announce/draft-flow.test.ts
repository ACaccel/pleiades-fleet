/* eslint-disable import-x/first */
import { ButtonStyle, MessageFlags, type ModalBuilder } from 'discord.js';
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
import { parseAnnounceId } from '../../../../src/handlers/announce-panel/custom-id';
import { CHANNEL_ID, ROLE_ID } from '../../../fixtures/announcement';
import { componentsOf, handlerHarness, json } from './harness';

afterEach(() => {
  scheduled.length = 0;
  vi.useRealTimers();
});

type Harness = ReturnType<typeof handlerHarness>;

/** Run `/announce create`, returning the draft form's custom ID. */
const openForm = async (h: Harness): Promise<string> => {
  await new announce().execute(h.command('create'), h.bot);
  const modal = h.last().modals[0] as ModalBuilder;
  return modal.toJSON().custom_id;
};

const submit = async (
  h: Harness,
  customId: string,
  fields: { title?: string; body?: string; time?: string; role?: string[] } = {},
  messageId?: string,
): Promise<void> => {
  await handleAnnounceInteraction(
    h.modal(
      customId,
      {
        text: {
          title: fields.title ?? 'Maintenance',
          body: fields.body ?? 'Restarting at 20:00.',
          time: fields.time ?? '',
        },
        resources: { channel: [CHANNEL_ID], role: fields.role ?? [] },
      },
      messageId === undefined ? {} : { messageId },
    ),
    h.bot,
  );
};

const buttonIds = (payload: unknown): string[] =>
  [...json(payload).matchAll(/"custom_id":"(announce\|[^"]+)"/g)].map((match) => match[1] ?? '');

describe('/announce create', () => {
  it('refuses members who may not publish before opening the form', async () => {
    const h = handlerHarness({ admins: [] });
    await new announce().execute(h.command('create'), h.bot);
    expect(h.last().modals).toHaveLength(0);
    expect(h.last().replies[0]).toMatchObject({
      content: 'replies:announce.forbidden',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('refuses an unsupported image before opening the form', async () => {
    const h = handlerHarness();
    await new announce().execute(
      h.command('create', undefined, {
        image: {
          url: 'https://cdn.discordapp.com/a.svg',
          name: 'a.svg',
          contentType: 'image/svg+xml',
          size: 10,
        },
      }),
      h.bot,
    );
    expect(h.last().modals).toHaveLength(0);
    expect(h.last().replies[0]?.content).toBe('replies:announce.problem.image_unsupported');
  });

  it('opens a five-field form bound to a one-use nonce', async () => {
    const h = handlerHarness();
    await new announce().execute(h.command('create'), h.bot);
    const modal = (h.last().modals[0] as ModalBuilder).toJSON();
    expect(modal.components).toHaveLength(5);
    expect(parseAnnounceId(modal.custom_id)).toMatchObject({ action: 'd_submit' });
    expect(json(modal)).toContain(`"default_values":[{"id":"${CHANNEL_ID}","type":"channel"}]`);
  });

  it('previews the post privately as members will see it, with the draft controls', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h), { role: [ROLE_ID] });
    expect(h.last().defers[0]?.flags).toBe(MessageFlags.Ephemeral);
    const preview = h.last().editReplies[0] as Record<string, unknown>;
    expect(preview.flags).toBe(MessageFlags.IsComponentsV2);
    expect(preview.allowedMentions).toEqual({ parse: [] });
    const text = json(preview.components);
    expect(text).toContain('## Maintenance\\nRestarting at 20:00.');
    expect(text).toContain('replies:announce.preview.now');
    expect(buttonIds(preview).map((id) => parseAnnounceId(id)?.action)).toEqual([
      'd_go',
      'd_edit',
      'd_more',
      'd_cancel',
    ]);
    expect(text).toContain(`"style":${ButtonStyle.Success}`);
  });

  it('shows the ping line above the card, as a preview that pings nobody', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h), { role: [ROLE_ID] });
    const preview = h.last().editReplies[0] as {
      components: Array<{ toJSON: () => { type: number; content?: string } }>;
      allowedMentions: unknown;
    };
    const [line, card] = preview.components.map((component) => component.toJSON());
    expect(line).toEqual({
      type: 10,
      content: `<@&${ROLE_ID}> replies:announce.ping_line:{"title":"Maintenance"}`,
    });
    expect(card?.type).toBe(17);
    expect(preview.allowedMentions).toEqual({ parse: [] });
  });

  it('shows no line above the card when no role is chosen', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h));
    const preview = h.last().editReplies[0] as {
      components: Array<{ toJSON: () => { type: number } }>;
    };
    expect(preview.components.map((component) => component.toJSON().type)).toEqual([17]);
  });

  it('refuses a replayed form', async () => {
    const h = handlerHarness();
    const form = await openForm(h);
    await submit(h, form);
    await submit(h, form, {}, 'preview-1');
    expect(h.last().replies[0]?.content ?? h.last().followUps[0]?.content).toBe(
      'replies:announce.expired',
    );
  });

  it('lists problems and disables publishing for a past time', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h), { time: '2020-01-01 10:00' });
    const preview = json(h.last().editReplies[0]);
    expect(preview).toContain('replies:announce.problem.time_past');
    const go = componentsOf(h.last().editReplies[0]).find((component) =>
      String(component.custom_id).startsWith('announce|d_go'),
    );
    expect(go?.disabled).toBe(true);
  });

  it('publishes now and turns the preview into the post card with a link', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h), { role: [ROLE_ID] });
    const go = buttonIds(h.last().editReplies[0]).find((id) => id.includes('d_go')) ?? '';
    await handleAnnounceInteraction(h.button(go), h.bot);
    expect(h.send).toHaveBeenCalledTimes(2);
    const line = (h.send.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(line.allowedMentions).toEqual({ parse: [], roles: [ROLE_ID] });
    const sent = (h.send.mock.calls[1] as unknown[])[0] as Record<string, unknown>;
    expect(sent.allowedMentions).toEqual({ parse: [] });
    const card = json(h.last().editReplies.at(-1));
    expect(card).toContain('replies:announce.notice.published');
    expect(card).toContain('discord.com/channels/');
    expect([...h.repo.posts.values()][0]?.status).toBe('published');
  });

  it('schedules a future time without posting', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h), { time: '2099-01-01 10:00' });
    expect(json(h.last().editReplies[0])).toContain('replies:announce.problem.time_too_far');
    const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const local = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(soon);
    const h2 = handlerHarness();
    await submit(h2, await openForm(h2), { time: local });
    const go = buttonIds(h2.last().editReplies[0]).find((id) => id.includes('d_go')) ?? '';
    await handleAnnounceInteraction(h2.button(go), h2.bot);
    expect(h2.send).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    expect(json(h2.last().editReplies.at(-1))).toContain('replies:announce.notice.scheduled');
  });

  it('keeps the draft to its author and its own preview', async () => {
    const h = handlerHarness({ admins: ['200000000000000001', 'other'] });
    await submit(h, await openForm(h));
    const go = buttonIds(h.last().editReplies[0]).find((id) => id.includes('d_go')) ?? '';
    await handleAnnounceInteraction(h.button(go, 'other'), h.bot);
    expect(h.last().replies[0]?.content).toBe('replies:announce.forbidden');
    await handleAnnounceInteraction(h.button(go, undefined, 'another-message'), h.bot);
    expect(h.last().replies[0]?.content).toBe('replies:announce.forbidden');
    expect(h.send).not.toHaveBeenCalled();
  });

  it('applies colour and footer choices from the more-options form', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h));
    const more = buttonIds(h.last().editReplies[0]).find((id) => id.includes('d_more')) ?? '';
    await handleAnnounceInteraction(h.button(more), h.bot);
    const form = (h.last().modals[0] as ModalBuilder).toJSON().custom_id;
    await handleAnnounceInteraction(
      h.modal(
        form,
        { selects: { accent: ['error'], show_author: ['off'] } },
        { messageId: 'preview-1' },
      ),
      h.bot,
    );
    const preview = json(h.last().editReplies[0]);
    expect(preview).toContain('"accent_color":15548997');
    expect(preview).not.toContain('replies:announce.footer');
  });

  it('discards the draft on cancel', async () => {
    const h = handlerHarness();
    await submit(h, await openForm(h));
    const cancel = buttonIds(h.last().editReplies[0]).find((id) => id.includes('d_cancel')) ?? '';
    await handleAnnounceInteraction(h.button(cancel), h.bot);
    expect(json(h.last().updates[0])).toContain('replies:announce.notice.discarded');
    await handleAnnounceInteraction(h.button(cancel), h.bot);
    expect(h.last().replies[0]?.content).toBe('replies:announce.expired');
  });

  it('says announcements are unavailable on a bot without server settings', async () => {
    const h = handlerHarness({ settings: false });
    await new announce().execute(h.command('create'), h.bot);
    expect(h.last().replies[0]?.content).toBe('replies:announce.unavailable');
  });
});
