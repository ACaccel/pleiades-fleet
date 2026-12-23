import { MessageFlags, type ModalBuilder } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduled } from '../../../helpers/fake-node-schedule';

import announce from '../../../../src/handlers/commands/announce';
import { handleAnnounceInteraction } from '../../../../src/handlers/announce-shared/interaction';
import { announceId } from '../../../../src/handlers/announce-shared/custom-id';
import { downloadDiscordImage } from '../../../../src/infra/discord/image-download';
import { CHANNEL_ID } from '../../../fixtures/announcement';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { handlerHarness, json } from './harness';

vi.mock(
  'node-schedule',
  async () => (await import('../../../helpers/fake-node-schedule')).fakeNodeSchedule,
);
vi.mock('../../../../src/infra/discord/image-download', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  downloadDiscordImage: vi.fn(),
}));

afterEach(() => {
  scheduled.length = 0;
  vi.mocked(downloadDiscordImage).mockReset();
});

type Harness = ReturnType<typeof handlerHarness>;

const IMAGE = {
  url: 'https://cdn.discordapp.com/attachments/1/2/pic.png',
  name: 'pic.png',
  contentType: 'image/png',
  size: 4,
};

const buttonIds = (payload: unknown): string[] =>
  [...json(payload).matchAll(/"custom_id":"(announce\|[^"]+)"/g)].map((match) => match[1] ?? '');

/** A draft with an attached picture, previewed and ready for its publish button. */
const previewWithImage = async (h: Harness): Promise<string> => {
  await new announce().execute(h.command('create', undefined, { image: IMAGE }), h.bot);
  const form = (h.last().modals[0] as ModalBuilder).toJSON().custom_id;
  await handleAnnounceInteraction(
    h.modal(form, {
      text: { title: 'Poster', body: 'See attached.', time: '' },
      resources: { channel: [CHANNEL_ID], role: [] },
    }),
    h.bot,
  );
  return buttonIds(h.last().editReplies[0]).find((id) => id.includes('d_go')) ?? '';
};

describe('publishing a draft with a picture', () => {
  it('downloads the picture and stores it with the post under a stable name', async () => {
    vi.mocked(downloadDiscordImage).mockResolvedValue({
      ok: true,
      bytes: Buffer.from([1, 2, 3, 4]),
      contentType: 'image/webp',
    });
    const h = handlerHarness();
    const go = await previewWithImage(h);
    await handleAnnounceInteraction(h.button(go), h.bot);
    expect(downloadDiscordImage).toHaveBeenCalledWith(IMAGE.url, expect.any(Number));
    const stored = [...h.repo.posts.values()][0];
    expect(stored).toMatchObject({
      title: 'Poster',
      status: 'published',
      image: { name: 'announcement.webp', contentType: 'image/webp', size: 4 },
    });
    expect(json(h.last().editReplies.at(-1))).toContain('replies:announce.notice.published');
    const sent = (h.send.mock.calls.at(-1) as unknown[])[0] as { files?: { name: string }[] };
    expect(sent.files?.[0]?.name).toBe('announcement.webp');
  });

  it.each(['too_large', 'unsupported', 'failed'] as const)(
    'tells the author when the picture is %s and stores nothing',
    async (reason) => {
      vi.mocked(downloadDiscordImage).mockResolvedValue({ ok: false, reason });
      const h = handlerHarness();
      const go = await previewWithImage(h);
      await handleAnnounceInteraction(h.button(go), h.bot);
      expect(h.last().followUps[0]).toMatchObject({
        content: `replies:announce.problem.image_${reason}`,
        flags: MessageFlags.Ephemeral,
      });
      expect(h.repo.posts.size).toBe(0);
      expect(h.send).not.toHaveBeenCalled();
    },
  );
});

describe('after a draft is committed', () => {
  it('says the post was not published when Discord refused it', async () => {
    const h = handlerHarness();
    const form = await (async () => {
      await new announce().execute(h.command('create'), h.bot);
      return (h.last().modals[0] as ModalBuilder).toJSON().custom_id;
    })();
    await handleAnnounceInteraction(
      h.modal(form, {
        text: { title: 'Notice', body: 'Body', time: '' },
        resources: { channel: [CHANNEL_ID], role: [] },
      }),
      h.bot,
    );
    const go = buttonIds(h.last().editReplies[0]).find((id) => id.includes('d_go')) ?? '';
    h.send.mockRejectedValue(new Error('Missing Access'));
    await handleAnnounceInteraction(h.button(go), h.bot);
    expect(json(h.last().editReplies.at(-1))).toContain('replies:announce.notice.not_published');
    expect([...h.repo.posts.values()][0]?.status).toBe('failed');
  });
});

describe('announcement components outside a usable server', () => {
  it('answers a component used in a direct message with the guild-only notice', async () => {
    const h = handlerHarness();
    const sink = newInteractionSink();
    await handleAnnounceInteraction(
      buildButtonInteraction({
        customId: announceId('m_page', '0'),
        guildId: null,
        message: { id: 'panel' } as never,
        sink,
      }),
      h.bot,
    );
    expect([...sink.replies, ...sink.followUps][0]).toMatchObject({
      content: 'errors:command.guild_only',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('answers an unusable custom id with the invalid notice', async () => {
    const h = handlerHarness();
    await handleAnnounceInteraction(h.button('announce|nonsense'), h.bot);
    expect(h.last().replies[0]?.content ?? h.last().followUps[0]?.content).toBe(
      'replies:announce.invalid',
    );
  });
});
