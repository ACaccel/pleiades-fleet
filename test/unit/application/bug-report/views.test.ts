/**
 * Bug-report V2 views: the starter card's sections and buttons, DM notices
 * with their ticket marker, relayed attachments, and the V2 limits.
 */
import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import {
  dmNotice,
  relayCard,
  starterCard,
  TICKET_BUTTON,
  TICKET_MARKER_ID,
  ticketMarkerText,
  type RelayedMessage,
} from '../../../../src/application/bug-report/views';
import type { BoundTranslate } from '../../../../src/core/i18n';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  countV2Components,
  v2TextLength,
} from '../../../../src/infra/discord/v2';

const t: BoundTranslate = (key, params) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`;

interface Json {
  readonly type: number;
  readonly id?: number;
  readonly content?: string;
  readonly custom_id?: string;
  readonly style?: number;
  readonly accent_color?: number;
  readonly media?: { readonly url: string };
  readonly items?: readonly { readonly media: { readonly url: string } }[];
  readonly accessory?: Json;
  readonly components?: readonly Json[];
}

const flatten = (node: Json): Json[] => [
  node,
  ...(node.components ?? []).flatMap(flatten),
  ...(node.accessory === undefined ? [] : [node.accessory]),
];

const texts = (node: Json): string[] =>
  flatten(node).flatMap((child) =>
    child.type === ComponentType.TextDisplay ? [child.content!] : [],
  );

const files = (
  count: number,
  contentType: string | null,
  prefix = 'f',
): RelayedMessage['attachments'] =>
  new Map(
    Array.from({ length: count }, (_, i) => [
      `${prefix}${i}`,
      { url: `https://cdn.example/${prefix}${i}`, name: `${prefix}${i}.bin`, contentType },
    ]),
  );

describe('starterCard', () => {
  const input = {
    number: 7,
    type: 'bug' as const,
    title: 'It broke',
    content: 'Steps to reproduce',
    reporter: { id: '42', displayAvatarURL: () => 'https://cdn.example/avatar.png' },
    source: { guildId: 'g1', guildName: 'Guild', channelId: 'c1' },
  };

  it('shows type, reporter and source in a section beside the avatar, buttons inside', () => {
    const json = starterCard(input, t).toJSON() as Json;
    const section = json.components?.find((child) => child.type === ComponentType.Section);
    const row = json.components?.find((child) => child.type === ComponentType.ActionRow);

    expect(json.accent_color).toBe(EMBED_COLORS.warning);
    expect(texts(json)[0]).toBe('## #7 It broke\nSteps to reproduce');
    expect(section?.components?.map((child) => child.content)).toEqual([
      '**replies:bug_report.field_type** replies:bug_report.type_bug',
      '**replies:bug_report.field_reporter** <@42> (42)',
      '**replies:bug_report.field_source** Guild (g1) <#c1>',
    ]);
    expect(section?.accessory?.media?.url).toBe('https://cdn.example/avatar.png');
    expect(row?.components?.map((button) => button.custom_id)).toEqual([
      TICKET_BUTTON.close,
      TICKET_BUTTON.reopen,
    ]);
  });

  it('names a DM source and keeps a long report within the text limit', () => {
    const json = starterCard(
      { ...input, source: null, title: 't'.repeat(100), content: 'c'.repeat(5000) },
      t,
    ).toJSON() as Json;

    expect(texts(json)).toContain(
      '**replies:bug_report.field_source** replies:bug_report.source_dm',
    );
    expect(v2TextLength([json as never])).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(texts(json)[0]).toMatch(/c…$/);
  });
});

describe('dmNotice', () => {
  it('ends in a ticket marker that reads back the number', () => {
    const card = dmNotice(
      {
        number: 12,
        color: EMBED_COLORS.info,
        title: 'Received #12: #99 in the title',
        body: 'Body',
      },
      t,
    );
    const json = card.toJSON() as Json;
    const marker = json.components?.at(-1);

    expect(texts(json)[0]).toBe('### Received #12: #99 in the title\nBody');
    expect(marker).toMatchObject({ id: TICKET_MARKER_ID });
    expect(marker?.content).toMatch(/^-# replies:bug_report\.ticket_marker/);
    expect(ticketMarkerText([card])).toBe(marker?.content);
  });

  it('reads no marker from components that lack one', () => {
    const json = { toJSON: () => ({ type: ComponentType.TextDisplay, content: '#5' }) };

    expect(ticketMarkerText([json])).toBeUndefined();
    expect(ticketMarkerText(undefined)).toBeUndefined();
  });
});

describe('relayCard', () => {
  const card = (message: RelayedMessage, markerFor?: number): Json =>
    relayCard(
      message,
      {
        author: 'Admin',
        color: EMBED_COLORS.info,
        ...(markerFor === undefined ? {} : { markerFor }),
      },
      t,
    ).toJSON() as Json;

  it('shows images in a gallery and other files as links, with a marker for DMs', () => {
    const json = card(
      {
        content: 'See attached',
        attachments: new Map([
          ...files(2, 'image/png', 'img'),
          ...files(1, 'application/pdf', 'doc'),
          ...files(1, null, 'raw'),
        ]),
      },
      7,
    );
    const gallery = json.components?.find((child) => child.type === ComponentType.MediaGallery);

    expect(texts(json)[0]).toBe('**Admin**\nSee attached');
    expect(gallery?.items?.map((item) => item.media.url)).toEqual([
      'https://cdn.example/img0',
      'https://cdn.example/img1',
    ]);
    expect(texts(json)[1]).toBe(
      '- [doc0.bin](https://cdn.example/doc0)\n- [raw0.bin](https://cdn.example/raw0)',
    );
    expect(json.components?.at(-1)).toMatchObject({ id: TICKET_MARKER_ID });
  });

  it('carries no marker into the hub post and omits empty parts', () => {
    const json = card({ content: '', attachments: new Map() });

    expect(texts(json)).toEqual(['**Admin**']);
    expect(flatten(json).some((child) => child.id === TICKET_MARKER_ID)).toBe(false);
  });

  it('lets a short message list many files', () => {
    const json = card({ content: 'Logs', attachments: files(12, 'text/plain') });

    expect(texts(json)[1]?.split('\n')).toHaveLength(12);
  });

  it('keeps ten images in the gallery and lists the rest, within the V2 limits', () => {
    const json = card(
      {
        content: 'x'.repeat(4000),
        attachments: new Map([...files(14, 'image/jpeg', 'img'), ...files(60, 'text/plain')]),
      },
      7,
    );
    const gallery = json.components?.find((child) => child.type === ComponentType.MediaGallery);

    expect(gallery?.items).toHaveLength(10);
    expect(texts(json)[1]).toContain('img13.bin');
    expect(texts(json)[1]).toMatch(/replies:bug_report\.files_more \{"count":\d+\}$/);
    expect(v2TextLength([json as never])).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components([json as never])).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
    expect(json.components?.at(-1)).toMatchObject({ id: TICKET_MARKER_ID });
  });
});
