import { describe, expect, it, vi } from 'vitest';
import type { MessageContextMenuCommandInteraction } from 'discord.js';

import MenuGiveScore from '../../../../src/handlers/commands/menu_give_score';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';

const buildInteraction = (reply: ReturnType<typeof vi.fn>) =>
  ({
    targetMessage: {
      id: '100000000000000001',
      url: 'https://discord.com/channels/1/2/3',
      content: 'Original message',
      member: null,
      author: { id: '100000000000000002', displayName: 'Author' },
    },
    reply,
  }) as unknown as MessageContextMenuCommandInteraction;

describe('menu_give_score reply failure', () => {
  it('lets a rejected reply reach the dispatcher instead of swallowing it', async () => {
    const failure = new Error('Unknown interaction');
    const reply = vi.fn().mockRejectedValue(failure);
    const { bot } = buildFakeBot({
      timeZone: 'UTC',
      personaName: 'Nijika',
      translator: echoTranslatorWithParams(),
    });

    await expect(new MenuGiveScore().execute(buildInteraction(reply), bot)).rejects.toBe(failure);

    expect(reply).toHaveBeenCalledTimes(1);
  });
});
