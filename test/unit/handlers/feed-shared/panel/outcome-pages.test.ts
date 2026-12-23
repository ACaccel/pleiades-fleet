import { describe, expect, it, vi } from 'vitest';
import { MessageFlags } from 'discord.js';

import { sendFeedOutcomePages } from '../../../../../src/handlers/feed-shared/panel/outcome-pages';
import type { PanelInteraction } from '../../../../../src/handlers/feed-shared/panel/context';
import { spyLogger } from '../../../../fixtures/runtime';
import { expectV2Edit } from '../../../../helpers/v2-edit';
import { expectV2Payload, texts } from '../../../../fixtures/discord/v2-card';

const build = (failures: readonly ('edit' | number)[] = []) => {
  const editReply = vi.fn(async (payload: unknown) => {
    if (failures.includes('edit')) throw new Error('edit failed');
    return payload;
  });
  let followUps = 0;
  const followUp = vi.fn(async (payload: unknown) => {
    followUps += 1;
    if (failures.includes(followUps)) throw new Error('follow-up failed');
    return payload;
  });
  const interaction = { editReply, followUp, guildId: 'g-1' } as unknown as PanelInteraction;
  return { interaction, editReply, followUp };
};

const deps = () => ({
  logger: spyLogger(),
  partialNotice: (count: number) => `partial:${String(count)}`,
});

describe('save outcome pages', () => {
  it('replaces the editor with the first page and sends the rest privately as V2', async () => {
    const { interaction, editReply, followUp } = build();

    const failed = await sendFeedOutcomePages(interaction, ['one', 'two', 'three'], deps());

    expect(failed).toBe(0);
    expect(texts(expectV2Edit(editReply.mock.calls[0]?.[0] as never))).toEqual(['one']);
    expect(followUp).toHaveBeenCalledTimes(2);
    for (const [index, call] of followUp.mock.calls.entries()) {
      const payload = call[0] as { flags: number };
      expect(payload.flags).toBe(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
      expect(
        texts(expectV2Payload({ ...payload, flags: MessageFlags.IsComponentsV2 } as never)),
      ).toEqual([['two', 'three'][index]]);
    }
  });

  it('isolates a failed page, delivers the rest and reports the gap once', async () => {
    const { interaction, followUp } = build([1]);

    const failed = await sendFeedOutcomePages(interaction, ['one', 'two', 'three'], deps());

    expect(failed).toBe(1);
    expect(followUp).toHaveBeenCalledTimes(3);
    expect(followUp.mock.calls.at(-1)?.[0]).toEqual({
      content: 'partial:1',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('counts a failed first page and still sends the others', async () => {
    const { interaction, followUp } = build(['edit']);

    expect(await sendFeedOutcomePages(interaction, ['one', 'two'], deps())).toBe(1);
    expect(followUp).toHaveBeenCalledTimes(2);
  });

  it('does nothing without pages', async () => {
    const { interaction, editReply } = build();

    expect(await sendFeedOutcomePages(interaction, [], deps())).toBe(0);
    expect(editReply).not.toHaveBeenCalled();
  });
});
