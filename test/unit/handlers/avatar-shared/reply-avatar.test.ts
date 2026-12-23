/**
 * Both avatar menus share one V2 card: a server profile avatar comes first,
 * beside the global one, as Discord shows it in that server; each image has a
 * link button that opens it at full size. The message menu shows the message
 * author's avatar. Nothing pings, and a failure after the V2 reply never edits
 * text into it.
 */
import path from 'node:path';

import { ButtonStyle, ComponentType } from 'discord.js';
import type {
  MessageContextMenuCommandInteraction,
  UserContextMenuCommandInteraction,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { loadCatalogResources } from '../../../../src/core/i18n/catalog-loader';
import { I18NextTranslator } from '../../../../src/core/i18n/i18next-translator';
import { avatarReply } from '../../../../src/handlers/commands/avatar-shared/reply-avatar';
import MenuAuthorAvatar from '../../../../src/handlers/commands/menu_author_avatar';
import MenuGetAvatar from '../../../../src/handlers/commands/menu_get_avatar';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  expectV2Payload,
  ofType,
  texts,
  type ComponentJson,
} from '../../../fixtures/discord/v2-card';

const GLOBAL = 'https://cdn.example/global.png';
const SERVER = 'https://cdn.example/server.png';
const K = 'replies:menu_get_avatar';

interface Target {
  readonly member?: { readonly displayName: string; readonly avatar: string | null } | null;
  readonly inGuild?: boolean;
  readonly editReply?: () => Promise<unknown>;
}

interface Payload {
  readonly components?: readonly unknown[];
  readonly flags?: number;
  readonly allowedMentions?: unknown;
  readonly content?: string;
}

const user = {
  id: 'u-1',
  displayName: 'Global_Name',
  displayAvatarURL: ({ size }: { size: number }) => `${GLOBAL}?size=${size}`,
};

const base = ({ member = null, inGuild = true, editReply: failing }: Target) => {
  const editReply = vi.fn(failing ?? (async (_payload: Payload) => undefined));
  const followUp = vi.fn(async (_payload: Payload) => undefined);
  const deleteReply = vi.fn(async () => undefined);
  const fetch = vi.fn(async () => {
    if (member === null) throw new Error('Unknown Member');
    return {
      ...member,
      displayAvatarURL: ({ size }: { size: number }) => `${SERVER}?size=${size}`,
    };
  });
  const interaction = {
    guildId: inGuild ? 'g-1' : null,
    guild: inGuild ? { members: { fetch } } : null,
    deferred: true,
    replied: false,
    deferReply: vi.fn(async () => undefined),
    editReply,
    followUp,
    deleteReply,
  };
  return { interaction, editReply, followUp, deleteReply, fetch };
};

/** Title, gallery items and buttons of the card. */
const cardOf = (editReply: ReturnType<typeof base>['editReply']) => {
  const payload = editReply.mock.calls[0]?.[0] as Payload;
  expect(payload.allowedMentions).toEqual({ parse: [] });
  const components = expectV2Payload(payload);
  return {
    accent: components[0]?.accent_color,
    title: texts(components)[0],
    images: ofType(components, ComponentType.MediaGallery)[0]?.items?.map((item) => [
      item.media.url,
      item.description,
    ]),
    buttons: ofType(components, ComponentType.Button).map((button: ComponentJson) => [
      button.style,
      button.label,
      button.url,
    ]),
  };
};

const bot = () => buildFakeBot({ translator: echoTranslatorWithParams() }).bot;

describe('avatar menus', () => {
  it('shows the server avatar beside the global one, each with an open button', async () => {
    const { interaction, editReply } = base({
      member: { displayName: 'Server Name', avatar: 'hash' },
    });

    await new MenuGetAvatar().execute(
      { ...interaction, targetUser: user } as unknown as UserContextMenuCommandInteraction,
      bot(),
    );

    expect(interaction.deferReply).toHaveBeenCalledWith();
    expect(cardOf(editReply)).toEqual({
      accent: 0x5865f2,
      title: `### ${K}.title:{"user":"Server Name"}`,
      images: [
        [`${SERVER}?size=4096`, `${K}.server_avatar`],
        [`${GLOBAL}?size=4096`, `${K}.global_avatar`],
      ],
      buttons: [
        [ButtonStyle.Link, `${K}.open_server`, `${SERVER}?size=4096`],
        [ButtonStyle.Link, `${K}.open_global`, `${GLOBAL}?size=4096`],
      ],
    });
  });

  it.each([
    ['a member without a server avatar', { member: { displayName: 'Global_Name', avatar: null } }],
    ['a target who is not a member', { member: null }],
    ['a menu opened outside a guild', { inGuild: false }],
  ] as const)('shows only the global avatar for %s', async (_case, target) => {
    const { interaction, editReply } = base(target);

    await new MenuGetAvatar().execute(
      { ...interaction, targetUser: user } as unknown as UserContextMenuCommandInteraction,
      bot(),
    );

    // The name is escaped so `_` stays literal.
    expect(cardOf(editReply)).toMatchObject({
      title: `### ${K}.title:{"user":"Global\\\\_Name"}`,
      images: [[`${GLOBAL}?size=4096`, `${K}.global_avatar`]],
      buttons: [[ButtonStyle.Link, `${K}.open_global`, `${GLOBAL}?size=4096`]],
    });
  });

  it('shows the message author avatar from the message menu', async () => {
    const { interaction, editReply, fetch } = base({
      member: { displayName: 'Server Name', avatar: 'hash' },
    });

    await new MenuAuthorAvatar().execute(
      {
        ...interaction,
        targetMessage: { author: user },
      } as unknown as MessageContextMenuCommandInteraction,
      bot(),
    );

    expect(fetch).toHaveBeenCalledWith('u-1');
    expect(cardOf(editReply).images?.[0]).toEqual([`${SERVER}?size=4096`, `${K}.server_avatar`]);
  });

  it('replaces a failed V2 reply with a private follow-up instead of editing text into it', async () => {
    const { interaction, editReply, deleteReply, followUp } = base({
      editReply: async () => {
        throw new Error('rejected');
      },
    });

    await new MenuGetAvatar().execute(
      { ...interaction, targetUser: user } as unknown as UserContextMenuCommandInteraction,
      bot(),
    );

    expect(editReply).toHaveBeenCalledTimes(1);
    expect(deleteReply).toHaveBeenCalledTimes(1);
    expect(followUp.mock.calls[0]?.[0]).toMatchObject({ flags: 64 });
    expect(followUp.mock.calls[0]?.[0].content).toContain(`${K}.failed`);
  });
});

const resources = loadCatalogResources({
  localesDir: path.resolve(__dirname, '../../../../src/i18n/locales'),
});

describe.each(['en', 'zh-TW'] as const)('avatar card catalog in %s', (locale) => {
  it('resolves every string of the card', async () => {
    const translator = await I18NextTranslator.create(resources, locale);
    const problems: string[] = [];
    avatarReply({ name: 'A', globalUrl: GLOBAL, serverUrl: SERVER }, (key, params) => {
      const full = `${K}.${key}`;
      const text = translator.t(full, params, locale);
      if (text === full || text.includes('{{')) problems.push(`${full} -> ${text}`);
      return text;
    });
    expect(problems).toEqual([]);
  });
});
