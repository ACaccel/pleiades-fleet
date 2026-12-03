/**
 * Giveaway draws pick distinct winners from every button entrant, the
 * card then shows the winners, cancelling checks who asks and marks the
 * card, and the entry button toggles a member's entry.
 */
import { MessageFlags } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ok } from '../../../src/core/result';
import {
  deleteGiveaway,
  drawWinners,
  GIVEAWAY_DRAW_POSTPONE_MS,
  giveawayJobKey,
  runGiveawayDraw,
  scheduleGiveaway,
  toggleGiveawayEntry,
  type GiveawayDeps,
} from '../../../src/application/giveaway/giveaway';
import { echoTranslator } from '../../fixtures/runtime';
import { echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';
import { cardButtonIds, cardText } from '../../fixtures/discord/v2-card';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';

const GUILD_ID = 'guild-1';
const MESSAGE_ID = 'msg-1';

const record = {
  channel_id: 'chan-1',
  message_id: MESSAGE_ID,
  winner_num: 2,
  prize: 'Prize',
  prize_owner_id: 'owner',
  end_time: Date.now() + 60_000,
  participants: [] as string[],
};

/** A giveaway posted as an embed: owner, winners, end time, notes. */
const legacyEmbed = {
  title: 'Prize',
  data: {},
  fields: [{ value: '<@owner>' }, { value: '2' }, { value: 'soon' }, { value: 'legacy notes' }],
};

const build = (
  entrantIds: readonly string[],
  cachedIds: readonly string[],
  stored: typeof record = record,
) => {
  const members = new Map(cachedIds.map((id) => [id, { id }]));
  const membersFetch = vi.fn(async ({ user }: { user: string[] }) => {
    for (const id of user) members.set(id, { id });
  });
  const giveaway = { ...stored, participants: [...stored.participants, ...entrantIds] };
  const edit = vi.fn(async (_options: unknown) => undefined);
  const message = {
    embeds: [legacyEmbed],
    edit,
  };
  const channel = {
    isSendable: () => true,
    messages: { fetch: vi.fn(async () => message) },
    send: vi.fn(async (_options: unknown) => undefined),
  };
  const repos = {
    giveaway: {
      findByMessageId: vi.fn(async () => ok(giveaway)),
      deleteByMessageId: vi.fn(async () => ok(true)),
      addParticipant: vi.fn(async () => ok(true)),
      removeParticipant: vi.fn(async () => ok(true)),
    },
  };
  const guild = {
    id: GUILD_ID,
    channels: { cache: new Map([['chan-1', channel]]) },
    members: { cache: members, fetch: membersFetch },
  };
  const deps = {
    client: { guilds: { cache: new Map([[GUILD_ID, guild]]) }, channels: { fetch: vi.fn() } },
    registry: { getRepos: () => repos, getChannel: () => undefined, listGuildIds: () => [] },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    logger: { warn: vi.fn(), error: vi.fn() },
    translator: echoTranslator(),
  } as unknown as GiveawayDeps;
  return { deps, channel, repos, membersFetch, edit };
};

describe('drawWinners', () => {
  it('picks distinct entrants, at most the requested count', () => {
    for (let i = 0; i < 50; i += 1) {
      const winners = drawWinners(['a', 'b', 'c', 'd'], 3);
      expect(new Set(winners).size).toBe(3);
    }
    expect(drawWinners(['a'], 5)).toEqual(['a']);
  });

  it('gives every entrant a chance to win', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) seen.add(drawWinners(['a', 'b', 'c'], 1)[0] as string);
    expect(seen).toEqual(new Set(['a', 'b', 'c']));
  });
});

describe('scheduleGiveaway entrants', () => {
  it('fetches members missing from the cache, 100 at a time', async () => {
    const entrants = Array.from({ length: 150 }, (_, i) => `u${String(i)}`);
    const { deps, channel, membersFetch } = build(entrants, ['u0']);

    await scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID);

    expect(membersFetch).toHaveBeenCalledTimes(2);
    const sent = channel.send.mock.calls[0]?.[0] as { allowedMentions: { users: string[] } };
    expect(sent.allowedMentions.users).toHaveLength(3);
    expect(sent.allowedMentions.users).toContain('owner');
  });

  it('draws each entered member once', async () => {
    const { deps, channel } = build(['both'], [], {
      ...record,
      winner_num: 10,
      participants: ['b1', 'both'],
    });

    await scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID);

    const sent = channel.send.mock.calls[0]?.[0] as { allowedMentions: { users: string[] } };
    expect(sent.allowedMentions.users).toHaveLength(3);
    expect(new Set(sent.allowedMentions.users)).toEqual(new Set(['both', 'b1', 'owner']));
  });

  it('shows the winners on the card, converting a legacy embed without pinging', async () => {
    const { deps, edit, channel } = build([], [], { ...record, participants: ['b1'] });

    await scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID);

    expect(channel.send.mock.calls[0]?.[0]).not.toHaveProperty('flags');
    const payload = edit.mock.calls[0]?.[0] as { components: unknown[] };
    expect(payload).toMatchObject({
      content: '',
      embeds: [],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    const text = cardText(payload.components);
    expect(text).toContain('replies:giveaway.title_ended');
    expect(text).toContain('replies:giveaway.line_winners');
    expect(text).toContain('legacy notes');
    expect(cardButtonIds(payload.components)).toEqual([]);
  });

  it('still completes the draw when the card cannot be edited', async () => {
    const { deps, edit, repos } = build([], []);
    edit.mockRejectedValueOnce(new Error('missing access'));

    expect(await scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID)).toEqual({ status: 'completed' });
    expect(repos.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it('pings an owner who also won only once', async () => {
    const { deps, channel, repos } = build(['owner'], ['owner']);

    await scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID);

    const sent = channel.send.mock.calls[0]?.[0] as { allowedMentions: { users: string[] } };
    expect(sent.allowedMentions.users).toEqual(['owner']);
    expect(repos.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE_ID);
  });
});

describe('draws when Discord cannot confirm the entrants', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries a failed member fetch and draws everyone once it answers', async () => {
    vi.useFakeTimers();
    const { deps, channel, membersFetch } = build(['u1', 'u2'], ['u1']);
    const fetchOnce = membersFetch.getMockImplementation()!;
    membersFetch
      .mockRejectedValueOnce(new Error("Members didn't arrive in time."))
      .mockImplementation(fetchOnce);

    const drawn = scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID);
    await vi.runAllTimersAsync();

    expect(await drawn).toEqual({ status: 'completed' });
    expect(membersFetch).toHaveBeenCalledTimes(2);
    const sent = channel.send.mock.calls[0]?.[0] as { allowedMentions: { users: string[] } };
    expect(new Set(sent.allowedMentions.users)).toEqual(new Set(['u1', 'u2', 'owner']));
  });

  it('postpones the draw and keeps the giveaway when the fetch keeps failing', async () => {
    vi.useFakeTimers();
    const { deps, channel, repos, membersFetch } = build(['u1', 'u2'], ['u1']);
    const fetchMembers = membersFetch.getMockImplementation()!;
    membersFetch.mockRejectedValue(new Error("Members didn't arrive in time."));

    const start = Date.now();
    const drawn = runGiveawayDraw(deps, GUILD_ID, MESSAGE_ID);
    await vi.advanceTimersByTimeAsync(5_000);
    await drawn;

    expect(membersFetch).toHaveBeenCalledTimes(3);
    expect(channel.send).not.toHaveBeenCalled();
    expect(repos.giveaway.deleteByMessageId).not.toHaveBeenCalled();
    expect(deps.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: GUILD_ID, messageId: MESSAGE_ID }),
      'giveaway draw postponed: entrants could not be fetched',
    );
    const job = deps.jobMap.get(giveawayJobKey(MESSAGE_ID));
    const retryAt = job?.nextInvocation()?.getTime() ?? 0;
    expect(retryAt).toBeGreaterThan(start + GIVEAWAY_DRAW_POSTPONE_MS);
    expect(retryAt).toBeLessThanOrEqual(Date.now() + GIVEAWAY_DRAW_POSTPONE_MS);

    membersFetch.mockImplementation(fetchMembers);
    await vi.advanceTimersByTimeAsync(GIVEAWAY_DRAW_POSTPONE_MS);
    expect(channel.send).toHaveBeenCalledOnce();
    expect(repos.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE_ID);
    job?.cancel();
  });
});

describe('deleteGiveaway', () => {
  it('refuses a requester the authority check rejects', async () => {
    const { deps, repos } = build([], []);

    const outcome = await deleteGiveaway(deps, GUILD_ID, MESSAGE_ID, () => false);

    expect(outcome).toEqual({ status: 'forbidden' });
    expect(repos.giveaway.deleteByMessageId).not.toHaveBeenCalled();
  });

  it('reports a giveaway that no longer exists', async () => {
    const { deps, repos } = build([], []);
    repos.giveaway.findByMessageId.mockResolvedValueOnce(ok(null as never));

    expect(await deleteGiveaway(deps, GUILD_ID, MESSAGE_ID)).toEqual({
      status: 'giveaway_not_found',
    });
  });

  it('removes the record and marks the announcement cancelled', async () => {
    const { deps, repos, edit } = build([], []);

    const outcome = await deleteGiveaway(deps, GUILD_ID, MESSAGE_ID, (owner) => owner === 'owner');

    expect(outcome).toEqual({ status: 'deleted' });
    expect(repos.giveaway.deleteByMessageId).toHaveBeenCalledWith(MESSAGE_ID);
    expect(edit).toHaveBeenCalledOnce();
    const payload = edit.mock.calls[0]?.[0] as { components: unknown[] };
    expect(payload).toMatchObject({ content: '', embeds: [], flags: MessageFlags.IsComponentsV2 });
    expect(cardText(payload.components)).toContain('replies:giveaway.cancelled_footer');
    expect(cardButtonIds(payload.components)).toEqual([]);
  });

  it('prefers the stored description over the legacy embed', async () => {
    const { deps, edit } = build([], [], { ...record, description: 'stored notes' } as never);

    await deleteGiveaway(deps, GUILD_ID, MESSAGE_ID);

    const text = cardText((edit.mock.calls[0]?.[0] as { components: unknown[] }).components);
    expect(text).toContain('stored notes');
    expect(text).not.toContain('legacy notes');
  });
});

describe('toggleGiveawayEntry', () => {
  it('enters a member and shows the new count on the card', async () => {
    const { deps, edit, repos } = build([], []);

    expect(await toggleGiveawayEntry(deps, GUILD_ID, MESSAGE_ID, 'u1')).toBe('entered');

    expect(repos.giveaway.addParticipant).toHaveBeenCalledWith(MESSAGE_ID, 'u1');
    expect(repos.giveaway.removeParticipant).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    const payload = edit.mock.calls[0]?.[0] as { components: unknown[] };
    expect(payload).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(cardButtonIds(payload.components)).toEqual(['giveaway|enter']);
  });

  it('withdraws a member who had already entered', async () => {
    const { deps, repos } = build([], []);
    repos.giveaway.addParticipant.mockResolvedValueOnce(ok(false));

    expect(await toggleGiveawayEntry(deps, GUILD_ID, MESSAGE_ID, 'u1')).toBe('withdrawn');
    expect(repos.giveaway.removeParticipant).toHaveBeenCalledWith(MESSAGE_ID, 'u1');
  });

  it('coalesces a burst of entries into one leading and one trailing edit of the latest count', async () => {
    vi.useFakeTimers();
    try {
      const built = build([], []);
      const deps = { ...built.deps, translator: echoTranslatorWithParams() };
      const entrants = ['u1', 'u2', 'u3', 'u4', 'u5'];
      for (const userId of entrants) {
        expect(await toggleGiveawayEntry(deps, GUILD_ID, MESSAGE_ID, userId)).toBe('entered');
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(built.edit).toHaveBeenCalledTimes(1);

      built.repos.giveaway.findByMessageId.mockResolvedValue(
        ok({ ...record, participants: entrants }),
      );
      await vi.advanceTimersByTimeAsync(3_000);
      expect(built.edit).toHaveBeenCalledTimes(2);
      const latest = built.edit.mock.calls[1]?.[0] as { components: unknown[] };
      expect(cardText(latest.components)).toContain('"count":5');

      await vi.advanceTimersByTimeAsync(10_000);
      expect(built.edit).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never redraws a card as open once the draw ends or cancels it', async () => {
    vi.useFakeTimers();
    try {
      const { deps, edit, repos } = build([], []);
      await toggleGiveawayEntry(deps, GUILD_ID, MESSAGE_ID, 'u1');
      await toggleGiveawayEntry(deps, GUILD_ID, MESSAGE_ID, 'u2');
      await vi.advanceTimersByTimeAsync(0);
      expect(edit).toHaveBeenCalledTimes(1);

      // The draw edits the card, and the trailing redraw finds the giveaway over.
      repos.giveaway.findByMessageId.mockResolvedValue(ok({ ...record, end_time: Date.now() - 1 }));
      await scheduleGiveaway(deps, GUILD_ID, MESSAGE_ID);
      const ended = edit.mock.calls.length;
      // An entry that passed its open check before the draw, redrawn after it.
      repos.giveaway.findByMessageId.mockResolvedValueOnce(ok(record));
      await toggleGiveawayEntry(deps, GUILD_ID, MESSAGE_ID, 'u3');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(edit).toHaveBeenCalledTimes(ended);
      const last = edit.mock.calls.at(-1)?.[0] as { components: unknown[] };
      expect(cardButtonIds(last.components)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses once the end time has passed or the giveaway is gone', async () => {
    const past = build([], [], { ...record, end_time: Date.now() - 1 });
    expect(await toggleGiveawayEntry(past.deps, GUILD_ID, MESSAGE_ID, 'u1')).toBe('ended');
    expect(past.repos.giveaway.addParticipant).not.toHaveBeenCalled();

    const gone = build([], []);
    gone.repos.giveaway.addParticipant.mockResolvedValueOnce(ok(false));
    gone.repos.giveaway.removeParticipant.mockResolvedValueOnce(ok(false));
    expect(await toggleGiveawayEntry(gone.deps, GUILD_ID, MESSAGE_ID, 'u1')).toBe('ended');
    expect(gone.edit).not.toHaveBeenCalled();
  });
});
