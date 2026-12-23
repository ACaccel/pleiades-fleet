/**
 * Unit tests for the gallery reader message and its customId contract:
 * button targets and disabled states at either end, unique ids when two
 * buttons target one page, first-page details, and round-tripping every id
 * the view writes.
 */
import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import {
  decodeGalleryButtonId,
  decodeGalleryModalId,
  encodeGalleryJumpButtonId,
  encodeGalleryJumpModalId,
  encodeGalleryPageButtonId,
  GALLERY_JUMP_INPUT_ID,
} from '../../../../src/application/gallery-reader/custom-id';
import {
  buildGalleryEdit,
  buildGalleryJumpModal,
  buildGalleryMessage,
} from '../../../../src/application/gallery-reader/view';
import type { Gallery } from '../../../../src/infra/link-preview';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { expectV2Payload, ofType, texts, topLevel } from '../../../fixtures/discord/v2-card';

const t = (key: string, params?: Record<string, unknown>): string =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`;

const gallery: Gallery = {
  source: 'wnacg',
  id: '100000',
  url: 'https://www.wnacg.com/photos-index-aid-100000.html',
  title: 'Title',
  subtitle: 'Original',
  tags: [{ type: 'tag', names: ['a', 'b'] }],
  pages: Array.from({ length: 3 }, (_, i) => ({ urls: [`https://img.example.net/${i}.jpg`] })),
  favorites: 7,
};
const image = { kind: 'file' as const, image: { data: Buffer.from([1]), extension: 'jpg' } };

const message = (page: number, media: Parameters<typeof buildGalleryMessage>[2] = image) =>
  buildGalleryMessage(gallery, page, media, t);

const buttons = (page: number) =>
  ofType(topLevel(message(page)), ComponentType.Button) as unknown as Array<{
    custom_id: string;
    disabled?: boolean;
    label?: string;
  }>;

const textOf = (page: number, media?: Parameters<typeof buildGalleryMessage>[2]): string =>
  texts(topLevel(message(page, media))).join('\n');

describe('buildGalleryMessage', () => {
  it('is one V2 container with the image, details and buttons, inside the limits', () => {
    const sent = message(1);
    const components = expectV2Payload(sent);
    expect(components).toHaveLength(1);
    expect(components[0]?.type).toBe(ComponentType.Container);
    expect(sent.allowedMentions).toEqual({ parse: [] });
    expect(sent.files[0]?.name).toBe('wnacg-100000-1.jpg');
  });

  it('shows details on the first page and disables backward buttons there', () => {
    const components = topLevel(message(1));
    const gallerySection = ofType(components, ComponentType.MediaGallery)[0];
    expect(gallerySection?.items?.[0]?.media.url).toBe('attachment://wnacg-100000-1.jpg');
    const body = textOf(1);
    expect(body).toContain(`### [Title](${gallery.url})`);
    expect(body).toContain('Original');
    expect(body).toContain('**replies:gallery_preview.tag_types.tag**: a, b');
    expect(body).toContain('**replies:gallery_preview.pages**: 3');
    expect(body).toContain('**replies:gallery_preview.favorites**: 7');
    expect(body).toContain('-# replies:gallery_preview.footer');
    expect(buttons(1).map((b) => b.disabled ?? false)).toEqual([true, true, false, false, false]);
  });

  it('points the gallery at a staged URL and uploads nothing', () => {
    const url = 'https://cdn.discordapp.com/attachments/1/2/wnacg-100000-2.jpg';
    const sent = message(2, { kind: 'url', url });
    expect(ofType(topLevel(sent), ComponentType.MediaGallery)[0]?.items?.[0]?.media.url).toBe(url);
    expect(sent.files).toEqual([]);
  });

  it('keeps later pages compact and disables forward buttons on the last page', () => {
    const body = textOf(3);
    expect(body).not.toContain('replies:gallery_preview.tag_types');
    expect(body).not.toContain('replies:gallery_preview.pages');
    expect(body).toContain('"page":3');
    const row = buttons(3);
    expect(row.map((b) => b.disabled ?? false)).toEqual([false, false, false, true, true]);
    expect(row[2]?.label).toBe('3 / 3');
  });

  it('keeps a hostile title and tags from becoming links or mentions, without backslashed brackets', () => {
    const hostile: Gallery = {
      ...gallery,
      title: '[x](https://evil.example) @everyone *bold*',
      subtitle: '[y](https://evil.example)',
      tags: [{ type: 'tag', names: ['[z](https://evil.example)', '`code`'] }],
    };
    const sent = buildGalleryMessage(hostile, 1, image, t);

    const body = texts(topLevel(sent)).join('\n');
    expect(body).toContain('### [\uFF3Bx\uFF3D(https://evil.example)');
    expect(body).not.toContain('\\[');
    expect(body).not.toContain('](https://evil');
    expect(body).toContain('\\`code\\`');
    expect(sent.allowedMentions).toEqual({ parse: [] });
  });

  it('degrades a huge tag list to an "N more" line within the text limit', () => {
    const many: Gallery = {
      ...gallery,
      title: 'T'.repeat(300),
      subtitle: 'S'.repeat(600),
      tags: Array.from({ length: 40 }, (_, i) => ({
        type: 'tag' as const,
        names: [`${'n'.repeat(900)}${String(i)}`],
      })),
    };

    const components = expectV2Payload(buildGalleryMessage(many, 1, image, t));

    expect(texts(components).join('\n')).toContain('replies:gallery_preview.more_tags');
  });

  it('builds an edit that clears the legacy fields and the previous upload', () => {
    const edit = buildGalleryEdit(gallery, 2, image, t);

    expect(edit.content).toBe('');
    expect(edit.embeds).toEqual([]);
    expect(edit.attachments).toEqual([]);
    expect(edit.files).toHaveLength(1);
    expectV2Edit(edit);
  });

  it('writes unique, decodable button ids targeting the right pages', () => {
    const row = buttons(2);
    const ids = row.map((b) => b.custom_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.map(decodeGalleryButtonId)).toEqual([
      { source: 'wnacg', id: '100000', action: 'page', page: 1 },
      { source: 'wnacg', id: '100000', action: 'page', page: 1 },
      { source: 'wnacg', id: '100000', action: 'jump', total: 3 },
      { source: 'wnacg', id: '100000', action: 'page', page: 3 },
      { source: 'wnacg', id: '100000', action: 'page', page: 3 },
    ]);
  });

  it('builds a jump form whose id decodes back to the gallery', () => {
    // Discord caps form labels at 45 characters, so the catalog key alone stands in.
    const modal = buildGalleryJumpModal(gallery, 3, (key) => key).toJSON();
    expect(decodeGalleryModalId(modal.custom_id)).toEqual({ source: 'wnacg', id: '100000' });
    expect(modal.custom_id).toBe(encodeGalleryJumpModalId(gallery));
    expect(modal.components[0]).toMatchObject({
      label: 'replies:gallery_preview.jump_label',
      component: { custom_id: GALLERY_JUMP_INPUT_ID, min_length: 1, max_length: 4 },
    });
  });
});

describe('gallery customId decoding', () => {
  it('round-trips the longest E-Hentai ids within the 100-character limit', () => {
    const target = { source: 'ehentai', id: '123456789-0123456789' } as const;
    const page = encodeGalleryPageButtonId(target, 9999, 'l');
    const jump = encodeGalleryJumpButtonId(target, 9999);
    const modal = encodeGalleryJumpModalId(target);
    expect(Math.max(page.length, jump.length, modal.length)).toBeLessThanOrEqual(100);
    expect(decodeGalleryButtonId(page)).toEqual({ ...target, action: 'page', page: 9999 });
    expect(decodeGalleryButtonId(jump)).toEqual({ ...target, action: 'jump', total: 9999 });
    expect(decodeGalleryModalId(modal)).toEqual(target);
  });

  it.each([
    'gallery_page|pixiv|1|2|n',
    'gallery_page|nhentai|abc|2|n',
    'gallery_page|ehentai|1-ABCDEF0123|2|n',
    'gallery_page|ehentai|1-0123|2|n',
    'gallery_page|ehentai|s0123456789-1-2|2|n',
    'gallery_page|nhentai|1|2|x',
    'gallery_page|nhentai|1|jump',
    'level_page|u|1',
  ])('rejects %s', (id) => {
    expect(decodeGalleryButtonId(id)).toBeUndefined();
  });

  it('rejects a modal id for an unknown source', () => {
    expect(decodeGalleryModalId('gallery_page|pixiv|1')).toBeUndefined();
  });
});
