/**
 * The event-channel cards: one V2 container per event with the actor beside
 * the title, Discord timestamps instead of embed timestamps, every image of a
 * deleted message in one gallery, mentions that never ping, and text that
 * stays inside Discord's limits however long the input. Every string resolves
 * in both locales.
 */
import path from 'node:path';

import { ButtonStyle, ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { loadCatalogResources } from '../../../src/core/i18n/catalog-loader';
import { I18NextTranslator } from '../../../src/core/i18n/i18next-translator';
import {
  joinWithin,
  messageDeleteView,
  messageUpdateView,
  roleUpdateView,
  type EventPayload,
} from '../../../src/plugins/guild-events/views';
import { expectV2Payload, ofType, texts } from '../../fixtures/discord/v2-card';

const t = (key: string, params?: Record<string, unknown>): string =>
  params === undefined ? key : `${key}${JSON.stringify(params)}`;

const AT = Date.UTC(2026, 11, 2, 9, 30);
const STAMP = `<t:${Math.floor(AT / 1000)}:f>`;
const actor = { id: 'u1', name: 'Mo_mo', avatarUrl: 'https://cdn.test/a.png' };

const updateInput = {
  author: actor,
  channelId: 'c1',
  before: 'old *text*',
  after: 'new <@u2>\nsecond line',
  url: 'https://discord.com/channels/g1/c1/m1',
  at: AT,
};

const deleteInput = {
  author: actor,
  channelId: 'c1',
  content: 'gone',
  attachments: [
    { name: 'a.png', url: 'https://cdn.test/a.png', contentType: 'image/png' },
    { name: 'b.jpg', url: 'https://cdn.test/b.jpg', contentType: 'image/jpeg' },
    { name: 'notes.txt', url: 'https://cdn.test/notes.txt', contentType: 'text/plain' },
    { name: 'c.gif', url: 'https://cdn.test/c.gif', contentType: 'image/gif' },
    { name: 'blob', url: 'https://cdn.test/blob', contentType: null },
  ],
  at: AT,
};

const [pngA, jpgB, notesTxt] = [
  { name: 'a.png', url: 'https://cdn.test/a.png', contentType: 'image/png' },
  { name: 'b.jpg', url: 'https://cdn.test/b.jpg', contentType: 'image/jpeg' },
  { name: 'notes.txt', url: 'https://cdn.test/notes.txt', contentType: 'text/plain' },
];

const roleInput = { member: actor, added: ['r1', 'r2'], removed: [], at: AT };

const container = (payload: EventPayload) => {
  const components = expectV2Payload(payload);
  expect(payload.allowedMentions).toEqual({ parse: [] });
  expect(components).toHaveLength(1);
  expect(components[0]?.type).toBe(ComponentType.Container);
  return components;
};

describe('guild-events cards', () => {
  it('heads every card with the actor, an avatar thumbnail and a Discord timestamp', () => {
    for (const payload of [
      roleUpdateView(roleInput, t),
      messageUpdateView(updateInput, t),
      messageDeleteView(deleteInput, t),
    ]) {
      const components = container(payload);
      const [section] = ofType(components, ComponentType.Section);
      expect(section?.accessory).toMatchObject({
        type: ComponentType.Thumbnail,
        media: { url: actor.avatarUrl },
      });
      const lines = texts(components);
      // The display name is escaped; the mention renders without pinging.
      expect(lines[0]).toContain(
        'replies:guild_events.actor{"name":"Mo\\\\_mo","mention":"<@u1>"}',
      );
      expect(lines.at(-1)).toBe(`-# ${STAMP}`);
    }
  });

  it('colours edits and role changes as info, deletions as neutral', () => {
    const accent = (payload: EventPayload) => container(payload)[0]?.accent_color;
    expect(accent(roleUpdateView(roleInput, t))).toBe(0x5865f2);
    expect(accent(messageUpdateView(updateInput, t))).toBe(0x5865f2);
    expect(accent(messageDeleteView(deleteInput, t))).toBe(0x99aab5);
  });

  it('lists added and removed roles, with a localised "none"', () => {
    const lines = texts(container(roleUpdateView(roleInput, t)));
    expect(lines[0]).toContain('### replies:guild_events.role_update.title');
    expect(lines).toContain(
      '**replies:guild_events.role_update.added**\n<@&r1>replies:guild_events.list_separator<@&r2>',
    );
    expect(lines).toContain(
      '**replies:guild_events.role_update.removed**\nreplies:guild_events.none',
    );
  });

  it('degrades a very long role list with an "N more" note', () => {
    const many = Array.from(
      { length: 300 },
      (_, i) => `1000000000000000${String(i).padStart(3, '0')}`,
    );
    const lines = texts(container(roleUpdateView({ ...roleInput, added: many }, t)));
    const added = lines.find((line) => line.includes('role_update.added')) ?? '';
    expect(added).toMatch(/replies:guild_events\.more\{"count":\d+\}$/);
  });

  it('quotes the text before and after an edit and links to the message', () => {
    const components = container(messageUpdateView(updateInput, t));
    const lines = texts(components);
    expect(lines[0]).toContain('replies:guild_events.channel{"channel":"<#c1>"}');
    expect(lines).toContain('**replies:guild_events.message_update.before**\n> old *text*');
    expect(lines).toContain(
      '**replies:guild_events.message_update.after**\n> new <@u2>\n> second line',
    );
    expect(ofType(components, ComponentType.Button)).toEqual([
      {
        type: ComponentType.Button,
        style: ButtonStyle.Link,
        label: 'replies:guild_events.message_update.jump',
        url: updateInput.url,
      },
    ]);
  });

  it('keeps two maximal edits inside the 4000-character limit', () => {
    const long = 'x\n'.repeat(2000);
    container(messageUpdateView({ ...updateInput, before: long, after: long }, t));
  });

  it('shows every image of a deleted message in one gallery and lists the other files', () => {
    const components = container(messageDeleteView(deleteInput, t));
    const [gallery, ...more] = ofType(components, ComponentType.MediaGallery);
    expect(more).toEqual([]);
    expect(gallery?.items?.map((item) => item.media.url)).toEqual([
      'https://cdn.test/a.png',
      'https://cdn.test/b.jpg',
      'https://cdn.test/c.gif',
    ]);
    const lines = texts(components);
    expect(lines).toContain('**replies:guild_events.message_delete.content**\n> gone');
    expect(lines).toContain(
      '**replies:guild_events.message_delete.files**\n- [notes.txt](https://cdn.test/notes.txt)\n- [blob](https://cdn.test/blob)',
    );
  });

  it('points uploaded copies at attachment:// and attaches non-images as file components', () => {
    const components = container(
      messageDeleteView(
        {
          ...deleteInput,
          attachments: [
            { ...pngA, uploadName: '1_a.png' },
            { ...notesTxt, uploadName: '2_notes.txt' },
          ],
        },
        t,
      ),
    );
    const [gallery] = ofType(components, ComponentType.MediaGallery);
    expect(gallery?.items?.map((item) => item.media.url)).toEqual(['attachment://1_a.png']);
    expect(ofType(components, ComponentType.File)).toEqual([
      expect.objectContaining({ file: { url: 'attachment://2_notes.txt' } }),
    ]);
    const lines = texts(components);
    expect(lines).toContain('-# a.png');
    // The original name stays readable; the uploaded copy has no CDN link.
    expect(lines).toContain('**replies:guild_events.message_delete.files**\n- notes.txt');
    expect(JSON.stringify(components)).not.toContain('cdn.test/notes.txt');
    expect(lines.join('\n')).not.toContain('links_may_expire');
  });

  it('puts uploaded images ahead of linked ones and flags the links as perishable', () => {
    const components = container(
      messageDeleteView(
        {
          ...deleteInput,
          attachments: [pngA, { ...jpgB, uploadName: '1_b.jpg' }],
        },
        t,
      ),
    );
    const [gallery] = ofType(components, ComponentType.MediaGallery);
    expect(gallery?.items?.map((item) => item.media.url)).toEqual([
      'attachment://1_b.jpg',
      'https://cdn.test/a.png',
    ]);
    expect(texts(components)).toContain('-# replies:guild_events.message_delete.links_may_expire');
  });

  it('lists a file only the archive knows by its bare name', () => {
    const components = container(
      messageDeleteView(
        {
          ...deleteInput,
          attachments: [{ name: 'orphan.bin', url: undefined, contentType: null }],
        },
        t,
      ),
    );
    expect(texts(components)).toContain(
      '**replies:guild_events.message_delete.files**\n- orphan.bin',
    );
  });

  it('stays inside the V2 limits with ten uploaded images and long names', () => {
    const attachments = Array.from({ length: 10 }, (_, i) => ({
      name: `${'n'.repeat(200)}${String(i)}.png`,
      url: undefined,
      contentType: 'image/png',
      uploadName: `${String(i + 1)}_n.png`,
    }));
    container(messageDeleteView({ ...deleteInput, content: 'x\n'.repeat(2000), attachments }, t));
  });

  it('caps the gallery at ten images', () => {
    const images = Array.from({ length: 12 }, (_, i) => ({
      name: `${String(i)}.png`,
      url: `https://cdn.test/${String(i)}.png`,
      contentType: 'image/png',
    }));
    const components = container(messageDeleteView({ ...deleteInput, attachments: images }, t));
    expect(ofType(components, ComponentType.MediaGallery)[0]?.items).toHaveLength(10);
  });

  it('marks a deleted message without text and adds no gallery or file list', () => {
    const components = container(
      messageDeleteView({ ...deleteInput, content: '', attachments: [] }, t),
    );
    expect(ofType(components, ComponentType.MediaGallery)).toEqual([]);
    expect(texts(components)).toContain(
      '**replies:guild_events.message_delete.content**\n-# replies:guild_events.no_content',
    );
  });
});

describe('joinWithin', () => {
  const more = (count: number) => `+${String(count)}`;

  it('joins everything that fits', () => {
    expect(joinWithin(['a', 'b'], ', ', 10, more)).toBe('a, b');
  });

  it('replaces what does not fit with one note', () => {
    expect(joinWithin(['aaa', 'bbb', 'ccc'], ', ', 8, more)).toBe('aaa, bbb, +1');
    expect(joinWithin(['aaaa'], ', ', 2, more)).toBe('+1');
  });
});

const resources = loadCatalogResources({
  localesDir: path.resolve(__dirname, '../../../src/i18n/locales'),
});

describe.each(['en', 'zh-TW'] as const)('guild-events catalog in %s', (locale) => {
  it('resolves every string on every card', async () => {
    const translator = await I18NextTranslator.create(resources, locale);
    const problems: string[] = [];
    const resolve = (key: string, params?: Record<string, unknown>): string => {
      const text = translator.t(key, params as never, locale);
      if (text === key || text.includes('{{')) problems.push(`${key} -> ${text}`);
      return text;
    };
    roleUpdateView(
      { ...roleInput, removed: [], added: Array.from({ length: 300 }, (_, i) => String(i)) },
      resolve,
    );
    messageUpdateView(updateInput, resolve);
    messageDeleteView({ ...deleteInput, content: '' }, resolve);
    expect(problems).toEqual([]);
  });
});
