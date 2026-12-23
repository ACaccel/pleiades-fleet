/**
 * The `/traffic` reply container stays inside Discord's Components V2 limits
 * (40 components, 4000 characters) however many top messages it is given:
 * what does not fit becomes one "N more" line instead of a rejected reply.
 */
import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import type { HotMessages } from '../../../../src/handlers/commands/traffic/shared/hot-messages';
import { dashboardReply } from '../../../../src/handlers/commands/traffic/shared/reply';
import { expectV2Payload, ofType, texts } from '../../../fixtures/discord/v2-card';

const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : `${key}${JSON.stringify(params)}`;

const hot = (count: number, length: number): HotMessages => ({
  heading: '**Top**',
  entries: Array.from({ length: count }, (_, i) => ({
    text: `${String(i)}.`.padEnd(length, 'x'),
    url: `https://discord.com/channels/g/c/${String(i)}`,
  })),
});

const build = (messages: HotMessages) => {
  const reply = dashboardReply(
    {
      title: 'T',
      image: Buffer.from('a'),
      imageAlt: 'summary',
      details: { image: Buffer.from('b'), alt: 'details' },
      hot: messages,
    },
    t,
  );
  if (reply.kind !== 'reply') throw new Error('Expected dashboard reply');
  expect(reply.payload.allowedMentions).toEqual({ parse: [] });
  return expectV2Payload(reply.payload);
};

describe('dashboardReply limits', () => {
  it('lists every top message that fits, each with its own jump button', () => {
    const components = build(hot(3, 40));
    const buttons = ofType(components, ComponentType.Button);
    expect(buttons.map((button) => button.url)).toEqual([
      'https://discord.com/channels/g/c/0',
      'https://discord.com/channels/g/c/1',
      'https://discord.com/channels/g/c/2',
    ]);
    expect(buttons.every((button) => button.label === 'replies:traffic.hot.jump')).toBe(true);
    expect(texts(components).some((line) => line.includes('hot.more'))).toBe(false);
  });

  it('turns messages past the component limit into an "N more" line', () => {
    const components = build(hot(20, 40));
    const sections = ofType(components, ComponentType.Section);
    expect(sections.length).toBeLessThan(20);
    expect(texts(components).at(-1)).toBe(
      `-# replies:traffic.hot.more{"count":${String(20 - sections.length)}}`,
    );
  });

  it('turns messages past the text limit into an "N more" line', () => {
    const components = build(hot(6, 900));
    const sections = ofType(components, ComponentType.Section);
    expect(sections.length).toBe(4);
    expect(texts(components).at(-1)).toBe('-# replies:traffic.hot.more{"count":2}');
  });

  it('describes each image, clipped to the 1024-character limit', () => {
    const reply = dashboardReply(
      {
        title: 'T',
        image: Buffer.from('a'),
        imageAlt: 'x'.repeat(2000),
        details: { image: Buffer.from('b'), alt: 'Top members: Ann (3)' },
      },
      t,
    );
    if (reply.kind !== 'reply') throw new Error('Expected dashboard reply');
    const items = ofType(expectV2Payload(reply.payload), ComponentType.MediaGallery).map(
      (gallery) => gallery.items?.[0]?.description,
    );
    expect(items[0]).toHaveLength(1024);
    expect(items[1]).toBe('Top members: Ann (3)');
  });
});
