/**
 * Unit tests for the `gallery_page` button and jump-form handlers: the
 * inactive-reader and age-restriction refusals, opening the jump form, a
 * page turn that replaces the previous upload, the single-response turn to
 * a staged page, a page that fails to load, and jump-form validation.
 */
import { describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags, type Message } from 'discord.js';

import gallery_page from '../../../src/handlers/buttons/gallery_page';
import gallery_page_modal from '../../../src/handlers/modals/gallery_page';
import type { GalleryPageOutcome } from '../../../src/application/gallery-reader/service';
import type { Gallery } from '../../../src/infra/link-preview';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  buildModalSubmitInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { expectV2Edit } from '../../helpers/v2-edit';
import { ofType, texts } from '../../fixtures/discord/v2-card';

const gallery: Gallery = {
  source: 'nhentai',
  id: '1',
  url: 'https://nhentai.net/g/1/',
  title: 'Title',
  tags: [],
  pages: Array.from({ length: 3 }, (_, i) => ({ urls: [`https://i1.nhentai.net/${i}.webp`] })),
};
const loaded = (page: number): GalleryPageOutcome => ({
  status: 'ok',
  gallery,
  page,
  media: { kind: 'file', image: { data: Buffer.from([1]), extension: 'webp' } },
});

const fakeReader = (
  outcome: GalleryPageOutcome,
  opts: { staged?: GalleryPageOutcome; busy?: boolean; source?: string } = {},
) => ({
  supports: (source: string): boolean => source === (opts.source ?? 'nhentai'),
  isBusy: vi.fn(() => opts.busy ?? false),
  stagedPage: vi.fn(() => opts.staged),
  loadPage: vi.fn(async () => outcome),
  serialize: vi.fn(async <T>(_key: string, task: () => Promise<T>) => task()),
});
const stagedOutcome: GalleryPageOutcome = {
  status: 'ok',
  gallery,
  page: 2,
  media: { kind: 'url', url: 'https://cdn.discordapp.com/attachments/1/2/p.webp' },
};

const channel = (nsfw: boolean) => ({ id: 'c-1', isThread: () => false, nsfw });
const message = { id: 'm-1' } as unknown as Message;

const mediaUrl = (components: ReturnType<typeof expectV2Edit>): string | undefined =>
  ofType(components, ComponentType.MediaGallery)[0]?.items?.[0]?.media.url;

const press = async (
  customId: string,
  opts: { reader?: ReturnType<typeof fakeReader>; nsfw?: boolean } = {},
) => {
  const sink = newInteractionSink();
  const showModal = vi.fn();
  const interaction = Object.assign(
    buildButtonInteraction({ customId, channel: channel(opts.nsfw ?? true), message, sink }),
    { showModal },
  );
  const { bot } = buildFakeBot({ galleryReader: opts.reader });
  await new gallery_page().execute(interaction, bot);
  return { sink, showModal };
};

describe('gallery_page button handler', () => {
  it('refuses privately when the reader is gone or the source is unknown', async () => {
    const { sink } = await press('gallery_page|nhentai|1|2|n');
    expect(sink.replies).toEqual([
      { content: 'replies:gallery_preview.inactive', flags: MessageFlags.Ephemeral },
    ]);
    const unknown = await press('gallery_page|wnacg|1|2|n', { reader: fakeReader(loaded(2)) });
    expect(unknown.sink.replies[0]?.content).toBe('replies:gallery_preview.inactive');
  });

  it('refuses outside an age-restricted channel without loading anything', async () => {
    const reader = fakeReader(loaded(2));
    const { sink } = await press('gallery_page|nhentai|1|2|n', { reader, nsfw: false });
    expect(sink.replies[0]?.content).toBe('replies:gallery_preview.age_restricted');
    expect(reader.loadPage).not.toHaveBeenCalled();
  });

  it('passes an E-Hentai gid-token id through to the reader', async () => {
    const reader = fakeReader(loaded(2), { source: 'ehentai' });
    await press('gallery_page|ehentai|618395-0439fa3666|2|n', { reader });
    expect(reader.loadPage).toHaveBeenCalledWith('ehentai', '618395-0439fa3666', 2);
  });

  it('opens the jump form from the position button', async () => {
    const reader = fakeReader(loaded(2));
    const { showModal, sink } = await press('gallery_page|nhentai|1|jump|3', { reader });
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(sink.deferUpdates).toHaveLength(0);
  });

  it('turns the page under the message lock and replaces the previous upload', async () => {
    const reader = fakeReader(loaded(2));
    const { sink } = await press('gallery_page|nhentai|1|2|n', { reader });
    expect(sink.deferUpdates).toHaveLength(1);
    expect(reader.serialize).toHaveBeenCalledWith('m-1', expect.any(Function));
    expect(reader.loadPage).toHaveBeenCalledWith('nhentai', '1', 2);
    const edit = sink.editReplies[0] as { attachments: unknown[]; files: unknown[] };
    expect(edit.attachments).toEqual([]);
    expect(edit.files).toHaveLength(1);
    // The page is an attachment the container's gallery refers to.
    expect(mediaUrl(expectV2Edit(sink.editReplies[0] ?? {}))).toMatch(/^attachment:\/\//);
  });

  it('answers a staged page in one update under the lock, without deferring', async () => {
    const reader = fakeReader(loaded(2), { staged: stagedOutcome });
    const { sink } = await press('gallery_page|nhentai|1|2|n', { reader });
    expect(reader.stagedPage).toHaveBeenCalledWith('nhentai', '1', 2);
    expect(reader.serialize).toHaveBeenCalledWith('m-1', expect.any(Function));
    expect(reader.loadPage).not.toHaveBeenCalled();
    expect(sink.deferUpdates).toHaveLength(0);
    expect(sink.editReplies).toHaveLength(0);
    const update = sink.updates[0] as { attachments: unknown[]; files: unknown[] };
    expect(update.files).toEqual([]);
    expect(update.attachments).toEqual([]);
    expect(mediaUrl(expectV2Edit(sink.updates[0] ?? {}))).toBe(
      'https://cdn.discordapp.com/attachments/1/2/p.webp',
    );
  });

  it('defers first when another turn holds the lock, even for a staged page', async () => {
    const reader = fakeReader(stagedOutcome, { staged: stagedOutcome, busy: true });
    const { sink } = await press('gallery_page|nhentai|1|2|n', { reader });
    expect(reader.stagedPage).not.toHaveBeenCalled();
    expect(sink.deferUpdates).toHaveLength(1);
    expect(sink.updates).toHaveLength(0);
    expect(sink.editReplies).toHaveLength(1);
  });

  it('shows a staged page by URL without uploading and drops the old attachment', async () => {
    const reader = fakeReader(stagedOutcome);
    const { sink } = await press('gallery_page|nhentai|1|2|n', { reader });
    const edit = sink.editReplies[0] as { attachments: unknown[]; files: unknown[] };
    expect(edit.files).toEqual([]);
    expect(edit.attachments).toEqual([]);
    expect(mediaUrl(expectV2Edit(sink.editReplies[0] ?? {}))).toBe(
      'https://cdn.discordapp.com/attachments/1/2/p.webp',
    );
  });

  it('converts a reader still posted as an embed by clearing its content and embeds', async () => {
    const reader = fakeReader(loaded(2), { staged: stagedOutcome });
    const { sink } = await press('gallery_page|nhentai|1|2|n', { reader });

    expect(sink.updates[0]).toMatchObject({ content: '', embeds: [] });
    expect(texts(expectV2Edit(sink.updates[0] ?? {})).join('\n')).toContain('### [Title]');
  });

  it('keeps the page and tells only the presser when it cannot be loaded', async () => {
    const { sink } = await press('gallery_page|nhentai|1|2|n', {
      reader: fakeReader({ status: 'unavailable' }),
    });
    expect(sink.editReplies).toHaveLength(0);
    expect(sink.followUps).toEqual([
      { content: 'replies:gallery_preview.unavailable', flags: MessageFlags.Ephemeral },
    ]);
  });
});

const submit = async (
  value: string,
  opts: { reader?: ReturnType<typeof fakeReader>; fromMessage?: boolean } = {},
) => {
  const sink = newInteractionSink();
  const interaction = Object.assign(
    buildModalSubmitInteraction({
      customId: 'gallery_page|nhentai|1',
      channel: channel(true) as never,
      textInputs: { page: value },
      sink,
    }),
    {
      message,
      isFromMessage: () => opts.fromMessage ?? true,
      deferUpdate: async () => {
        sink.deferUpdates.push({});
        sink.acknowledged.deferred = true;
      },
    },
  );
  const { bot } = buildFakeBot({ galleryReader: opts.reader });
  await new gallery_page_modal().execute(interaction, bot);
  return sink;
};

describe('gallery_page jump form handler', () => {
  it('jumps to the submitted page', async () => {
    const reader = fakeReader(loaded(3));
    const sink = await submit(' 3 ', { reader });
    expect(reader.loadPage).toHaveBeenCalledWith('nhentai', '1', 3);
    expect(sink.editReplies).toHaveLength(1);
  });

  it.each(['0', 'abc', '-1', '1.5'])('rejects %s as a page number', async (value) => {
    const reader = fakeReader(loaded(1));
    const sink = await submit(value, { reader });
    expect(sink.replies[0]?.content).toBe('replies:gallery_preview.jump_invalid');
    expect(reader.loadPage).not.toHaveBeenCalled();
  });

  it('refuses a form that did not come from a reader message', async () => {
    const sink = await submit('2', { reader: fakeReader(loaded(2)), fromMessage: false });
    expect(sink.replies[0]?.content).toBe('replies:gallery_preview.inactive');
  });
});
