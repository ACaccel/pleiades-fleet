/** The giveaway card's entry button answers privately with what changed. */
import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import GiveawayButtons from '../../../../src/handlers/buttons/giveaway';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';

const stored = {
  message_id: 'card',
  channel_id: 'c1',
  prize: 'Prize',
  prize_owner_id: 'owner',
  winner_num: 1,
  end_time: Date.now() + 60_000,
  participants: [] as string[],
};

const setup = ({ entered = false, failing = false } = {}) => {
  const edit = vi.fn(async (_options: unknown) => undefined);
  const channel = {
    isSendable: () => true,
    messages: { fetch: vi.fn(async () => ({ edit, embeds: [] })) },
  };
  const guild = { id: 'g1', channels: { cache: new Map([['c1', channel]]) } };
  const giveaway = {
    findByMessageId: vi.fn(async () =>
      failing ? err(databaseErrorFrom(new Error('down'), { operation: 't' })) : ok(stored),
    ),
    addParticipant: vi.fn(async () => ok(!entered)),
    removeParticipant: vi.fn(async () => ok(entered)),
  };
  const repos = { giveaway };
  const { bot } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    getRepos: () => repos,
    client: { guilds: { cache: new Map([['g1', guild]]) }, channels: { fetch: vi.fn() } },
    guildRegistry: { getRepos: () => repos },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
  });
  const press = async (userId = 'u1', guildId: string | null = 'g1') => {
    const pressSink = newInteractionSink();
    await new GiveawayButtons().execute(
      buildButtonInteraction({
        customId: 'giveaway|enter',
        userId,
        ...(guildId === null ? { guildId: null } : { guild: buildGuild({ id: guildId }) }),
        message: buildMessage({ id: 'card' }),
        sink: pressSink,
      }),
      bot,
    );
    return pressSink;
  };
  return { giveaway, edit, press };
};

const run = async ({ entered = false, guildId = 'g1' as string | null, failing = false } = {}) => {
  const { giveaway, edit, press } = setup({ entered, failing });
  const sink = await press('u1', guildId);
  return { sink, giveaway, edit, content: sink.editReplies[0]?.content };
};

describe('giveaway entry button', () => {
  it('enters privately and refreshes the card', async () => {
    const { sink, content, giveaway, edit } = await run();

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(content).toBe('replies:giveaway.entry_entered');
    expect(giveaway.addParticipant).toHaveBeenCalledWith('card', 'u1');
    await vi.waitFor(() =>
      expect(edit).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.IsComponentsV2 }),
      ),
    );
  });

  it('answers every press of a burst at once and redraws the card once more after it', async () => {
    vi.useFakeTimers();
    try {
      const { edit, giveaway, press } = setup();
      for (const userId of ['u1', 'u2', 'u3', 'u4']) {
        const sink = await press(userId);
        expect(sink.editReplies[0]?.content).toBe('replies:giveaway.entry_entered');
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(edit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(edit).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(edit).toHaveBeenCalledTimes(2);
      expect(giveaway.addParticipant).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('withdraws on a second press', async () => {
    expect((await run({ entered: true })).content).toBe('replies:giveaway.entry_withdrawn');
  });

  it('treats a press outside a guild as ended', async () => {
    const { content, giveaway } = await run({ guildId: null });
    expect(content).toBe('replies:giveaway.entry_ended');
    expect(giveaway.findByMessageId).not.toHaveBeenCalled();
  });

  it('answers a failure privately with a trace ID and leaves the card alone', async () => {
    const { content, edit } = await run({ failing: true });
    expect(content).toMatch(/^replies:giveaway\.failed:\{"traceId":"[0-9a-z]{6}"\}$/);
    expect(edit).not.toHaveBeenCalled();
  });
});
