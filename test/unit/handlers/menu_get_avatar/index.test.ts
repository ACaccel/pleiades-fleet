/**
 * The "get avatar" user menu: a server profile avatar comes first, beside
 * the global one, as Discord shows it in that server, and each image has an
 * open button. A target who is not a member falls back to the global profile.
 */
import { describe, expect, it } from 'vitest';
import { ComponentType } from 'discord.js';

import MenuGetAvatar from '../../../../src/handlers/commands/menu_get_avatar';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildUserContextMenuInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { expectV2Payload, ofType, texts } from '../../../fixtures/discord/v2-card';

const GLOBAL = 'https://cdn.example/global.png';
const SERVER = 'https://cdn.example/server.png';

const open = async (input: Omit<Parameters<typeof buildUserContextMenuInteraction>[0], 'sink'>) => {
  const { bot } = buildFakeBot({ translator: echoTranslatorWithParams() });
  const sink = newInteractionSink();
  await new MenuGetAvatar().execute(buildUserContextMenuInteraction({ ...input, sink }), bot);
  const components = expectV2Payload(sink.editReplies[0] ?? {});
  return {
    sink,
    title: texts(components)[0],
    images: ofType(components, ComponentType.MediaGallery)[0]?.items?.map((item) => item.media.url),
    buttons: ofType(components, ComponentType.Button).map((button) => button.url),
  };
};

const targetUser = { id: 't-1', displayName: 'Global Name', avatarUrl: GLOBAL };

describe('menu_get_avatar', () => {
  it('shows the server avatar at full size beside the global one', async () => {
    const { sink, ...card } = await open({
      targetUser,
      targetMember: { displayName: 'Server Name', avatarUrl: SERVER },
    });

    // The reply is public: the menu is for showing an avatar to the channel.
    expect(sink.defers).toEqual([{}]);
    expect(card).toEqual({
      title: '### replies:menu_get_avatar.title:{"user":"Server Name"}',
      images: [`${SERVER}?size=4096`, `${GLOBAL}?size=4096`],
      buttons: [`${SERVER}?size=4096`, `${GLOBAL}?size=4096`],
    });
  });

  it('shows the global avatar for a member without a server avatar', async () => {
    const { sink: _sink, ...card } = await open({
      targetUser,
      targetMember: { displayName: 'Server Name' },
    });

    expect(card).toEqual({
      title: '### replies:menu_get_avatar.title:{"user":"Server Name"}',
      images: [`${GLOBAL}?size=4096`],
      buttons: [`${GLOBAL}?size=4096`],
    });
  });

  it.each([
    ['a target who is not a member', { targetMember: null }],
    ['a menu opened outside a guild', { guildId: null }],
  ])('falls back to the global profile for %s', async (_case, input) => {
    const card = await open({ targetUser, ...input });

    expect(card.title).toBe('### replies:menu_get_avatar.title:{"user":"Global Name"}');
    expect(card.images).toEqual([`${GLOBAL}?size=4096`]);
    expect(card.buttons).toHaveLength(1);
  });
});
