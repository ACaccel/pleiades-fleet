/** The retired `/reply delete` menu answers privately that it is stale and deletes nothing. */
import { MessageFlags } from 'discord.js';
import { describe, expect, it } from 'vitest';

import delete_reply from '../../../../src/handlers/select-menus/delete_reply';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildStringSelectInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

describe('delete_reply (retired)', () => {
  it('points the member at the panel without touching the store', async () => {
    const getRepos = () => {
      throw new Error('the retired menu must not read the store');
    };
    const { bot } = buildFakeBot({ getRepos });
    const sink = newInteractionSink();

    await new delete_reply().execute(
      buildStringSelectInteraction({ customId: 'delete_reply|0', values: ['x'], sink }),
      bot,
    );

    expect(sink.replies).toEqual([
      { content: 'replies:reply_panel.stale', flags: MessageFlags.Ephemeral },
    ]);
  });
});
