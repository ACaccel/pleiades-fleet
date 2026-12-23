import { describe, expect, it } from 'vitest';
import { ComponentType } from 'discord.js';

import MenuGetAvatar from '../../../src/handlers/commands/menu_get_avatar';
import { dashboardReply } from '../../../src/handlers/commands/traffic/shared/reply';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import {
  buildUserContextMenuInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { ofType, topLevel } from '../../fixtures/discord/v2-card';

describe('embed presentation', () => {
  it('uses the information accent for the avatar context menu', async () => {
    const avatarUrl = 'https://cdn.example.test/avatar.png';
    const { bot } = buildFakeBot();
    const sink = newInteractionSink();
    const menu = buildUserContextMenuInteraction({
      targetUser: { id: 'u2', displayName: 'Alice', avatarUrl },
      sink,
    });

    await new MenuGetAvatar().execute(menu, bot);

    const components = topLevel(sink.editReplies[0] ?? {});
    expect(components[0]?.accent_color).toBe(0x5865f2);
    // The builder appends the requested size, so the largest one is asked for.
    expect(ofType(components, ComponentType.MediaGallery)[0]?.items?.[0]?.media.url).toBe(
      `${avatarUrl}?size=4096`,
    );
  });

  it('uses the information accent on the traffic dashboard with both pages', () => {
    const reply = dashboardReply(
      {
        title: 'Server activity',
        image: Buffer.from('overview'),
        imageAlt: 'overview',
        details: { image: Buffer.from('details'), alt: 'details' },
      },
      (key) => key,
    );
    expect(reply.kind).toBe('reply');
    if (reply.kind !== 'reply') throw new Error('Expected dashboard reply');
    const components = topLevel(reply.payload);
    expect(components.map((component) => component.accent_color)).toEqual([0x5865f2]);
    expect(
      ofType(components, ComponentType.MediaGallery).map(
        (gallery) => gallery.items?.[0]?.media.url,
      ),
    ).toEqual(['attachment://traffic-dashboard.png', 'attachment://traffic-details.png']);
  });
});
