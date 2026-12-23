/**
 * The sticker/emoji menu answers with one V2 message: a line per item with a
 * link to its original file, every previewable item in one gallery, a note
 * for Lottie stickers and an "only the first ten" line. Nothing pings, and a
 * failure after the V2 reply never edits text into it.
 */
import path from 'node:path';

import {
  Collection,
  ComponentType,
  StickerFormatType,
  type MessageContextMenuCommandInteraction,
  type Sticker,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { loadCatalogResources } from '../../../../src/core/i18n/catalog-loader';
import { I18NextTranslator } from '../../../../src/core/i18n/i18next-translator';
import type { Translator } from '../../../../src/core/i18n';
import MenuGetSticker from '../../../../src/handlers/commands/menu_get_sticker';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { expectV2Payload, ofType, texts } from '../../../fixtures/discord/v2-card';

const sticker = (id: string, format = StickerFormatType.PNG) =>
  ({ id, name: `s_${id}`, url: `https://media.example/${id}.png`, format }) as Sticker;

interface Payload {
  readonly content?: string;
  readonly components?: readonly unknown[];
  readonly flags?: number;
  readonly allowedMentions?: unknown;
}

const run = async (
  content: string,
  stickers: Sticker[],
  options: { editReply?: (payload: Payload) => Promise<unknown>; translator?: Translator } = {},
) => {
  const editReply = vi.fn(options.editReply ?? (async (_payload: Payload) => undefined));
  const followUp = vi.fn(async (_payload: Payload) => undefined);
  const deleteReply = vi.fn(async () => undefined);
  const reply = vi.fn(async (_payload: Payload) => undefined);
  const deferReply = vi.fn(async () => undefined);
  const interaction = {
    guildId: 'g-1',
    deferred: true,
    replied: false,
    deferReply,
    reply,
    editReply,
    followUp,
    deleteReply,
    targetMessage: {
      content,
      stickers: new Collection(stickers.map((item) => [item.id, item] as const)),
      messageSnapshots: new Collection(),
    },
  } as unknown as MessageContextMenuCommandInteraction;
  const { bot } = buildFakeBot({ translator: options.translator ?? echoTranslatorWithParams() });
  await new MenuGetSticker().execute(interaction, bot);
  return { editReply, followUp, deleteReply, reply, deferReply };
};

const K = 'replies:menu_get_sticker';

describe('menu_get_sticker', () => {
  it('shows every item in one gallery with a line and link each', async () => {
    const { editReply } = await run('<:cat:11> <a:dance:22>', [sticker('1')]);
    const payload = editReply.mock.calls[0]?.[0] as Payload;
    expect(payload.allowedMentions).toEqual({ parse: [] });
    const components = expectV2Payload(payload);
    expect(components).toHaveLength(1);
    expect(components[0]?.accent_color).toBe(0x5865f2);
    const gallery = ofType(components, ComponentType.MediaGallery);
    expect(gallery).toHaveLength(1);
    expect(gallery[0]?.items?.map((item) => [item.media.url, item.description])).toEqual([
      ['https://media.example/1.png?size=4096', 's_1'],
      ['https://cdn.discordapp.com/emojis/11.png?size=4096', 'cat'],
      ['https://cdn.discordapp.com/emojis/22.gif?size=4096', 'dance'],
    ]);
    expect(texts(components)[0]?.split('\n')).toEqual([
      `**${K}.sticker_title:{"name":"s\\\\_1"}** · [${K}.open](https://media.example/1.png?size=4096)`,
      `**${K}.emoji_title:{"name":"cat"}** · [${K}.open](https://cdn.discordapp.com/emojis/11.png?size=4096)`,
      `**${K}.emoji_title:{"name":"dance"}** · [${K}.open](https://cdn.discordapp.com/emojis/22.gif?size=4096)`,
    ]);
  });

  it('notes a Lottie sticker instead of putting it in the gallery', async () => {
    const { editReply } = await run('', [sticker('9', StickerFormatType.Lottie)]);
    const components = expectV2Payload(editReply.mock.calls[0]?.[0] as Payload);
    expect(ofType(components, ComponentType.MediaGallery)).toEqual([]);
    expect(texts(components)[0]).toBe(
      `**${K}.sticker_title:{"name":"s\\\\_9"}** · [${K}.open](https://media.example/9.png)\n-# ${K}.lottie_note`,
    );
  });

  it('shows the first ten items and says the rest were left out', async () => {
    const emoji = Array.from({ length: 12 }, (_, i) => `<:e${String(i)}:${String(100 + i)}>`);
    const { editReply } = await run(emoji.join(' '), []);
    const components = expectV2Payload(editReply.mock.calls[0]?.[0] as Payload);
    expect(ofType(components, ComponentType.MediaGallery)[0]?.items).toHaveLength(10);
    expect(texts(components).at(-1)).toBe(`-# ${K}.more_omitted:{"count":10}`);
  });

  it('answers a message without media privately, before any public deferral', async () => {
    const { editReply, reply, deferReply } = await run('just text', []);
    expect(reply.mock.calls[0]?.[0]).toEqual({ content: `${K}.not_found`, flags: 64 });
    expect(deferReply).not.toHaveBeenCalled();
    expect(editReply).not.toHaveBeenCalled();
  });

  it('replaces a failed V2 reply with a private follow-up instead of editing text into it', async () => {
    const { editReply, deleteReply, followUp } = await run('<:cat:11>', [], {
      editReply: async () => {
        throw new Error('rejected');
      },
    });
    expect(editReply).toHaveBeenCalledTimes(1);
    expect(deleteReply).toHaveBeenCalledTimes(1);
    expect(followUp.mock.calls[0]?.[0]).toMatchObject({ flags: 64 });
    expect(followUp.mock.calls[0]?.[0].content).toContain(`${K}.failed`);
  });
});

const resources = loadCatalogResources({
  localesDir: path.resolve(__dirname, '../../../../src/i18n/locales'),
});

describe.each(['en', 'zh-TW'] as const)('menu_get_sticker catalog in %s', (locale) => {
  it('resolves every string of the reply', async () => {
    const real = await I18NextTranslator.create(resources, locale);
    const problems: string[] = [];
    const translator: Translator = {
      tStrict: (key, params) => real.tStrict(key, params, locale),
      listMissingKeys: (reference) => real.listMissingKeys(reference),
      t: (key, params) => {
        const text = real.t(key, params, locale);
        if (text === key || text.includes('{{')) problems.push(`${key} -> ${text}`);
        return text;
      },
    };
    const emoji = Array.from({ length: 11 }, (_, i) => `<:e${String(i)}:${String(100 + i)}>`);
    await run(emoji.join(' '), [sticker('9', StickerFormatType.Lottie)], { translator });
    expect(problems).toEqual([]);
  });
});
