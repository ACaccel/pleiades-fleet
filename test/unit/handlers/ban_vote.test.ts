/* eslint-disable import-x/first */
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node-schedule', () => ({
  default: { scheduleJob: () => ({ cancel: vi.fn() }) },
}));

import BanVoteButton from '../../../src/handlers/buttons/ban_vote';
import type { ModerationVote } from '../../../src/persistence/repositories/moderation-vote.repo';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { FakeModerationVoteRepo } from '../../fixtures/moderation-vote-repo';
import { v2Buttons, v2Text } from '../../fixtures/v2-card';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';

const GUILD = '100000000000000001';
const CHANNEL = '100000000000000002';
const TARGET = '100000000000000004';
const INITIATOR = '100000000000000005';
const VOTER = '100000000000000006';
const VOTE_ID = 'c'.repeat(24);

const openVote = (overrides: Partial<ModerationVote> = {}): ModerationVote => ({
  id: VOTE_ID,
  botId: 'bot-1',
  guildId: GUILD,
  channelId: CHANNEL,
  messageId: 'card',
  kind: 'timeout',
  ballotMode: 'button',
  targetId: TARGET,
  initiatorId: INITIATOR,
  threshold: { mode: 'fixed', required: 2 },
  voterRoleIds: [],
  durationMinutes: 2,
  endsAt: Date.now() + 60_000,
  status: 'open',
  createdAt: Date.now(),
  ballots: {},
  ...overrides,
});

interface PressOptions {
  readonly member?: unknown;
  readonly permissions?: readonly bigint[];
  readonly customId?: string;
  readonly channelId?: string;
  readonly bot?: boolean;
}

const harness = () => {
  const votes = new FakeModerationVoteRepo();
  const guild = buildGuild({ id: GUILD });
  const edit = vi.fn(async (_view: unknown) => undefined);
  const channel = {
    id: CHANNEL,
    isSendable: () => true,
    messages: { fetch: vi.fn(async () => ({ edit })) },
  };
  const { bot } = buildFakeBot({
    client: { channels: { cache: new Map([[CHANNEL, channel]]) } },
    clientId: 'bot-1',
    isAdmin: (id: string) => id === 'admin',
    personaName: 'Persona',
    voteFlavor: 'Burn!',
    getRepos: () => ({ moderationVote: votes }),
    guildRegistry: { getRepos: () => ({ moderationVote: votes }), listGuildIds: () => [GUILD] },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
  });
  const press = async (action: string, userId: string, options: PressOptions = {}) => {
    const sink = newInteractionSink();
    const interaction = buildButtonInteraction({
      customId: options.customId ?? `ban_vote|${action}|${VOTE_ID}`,
      userId,
      guild,
      guildId: GUILD,
      channel: { id: options.channelId ?? CHANNEL } as never,
      member: (options.member ?? null) as never,
      ...(options.permissions ? { memberPermissions: options.permissions } : {}),
      sink,
    });
    if (options.bot) Object.assign(interaction.user, { bot: true });
    await new BanVoteButton().execute(interaction, bot);
    return sink;
  };
  return { votes, press, bot, edit };
};

type Update = Parameters<typeof v2Text>[0] & { content?: string; flags?: number };

afterEach(() => {
  vi.clearAllMocks();
});

describe('/ban_user ballot buttons', () => {
  it('casts, switches and withdraws a ballot, answering privately at once', async () => {
    const h = harness();
    h.votes.seed(openVote());
    const first = await h.press('yes', VOTER);
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({ [VOTER]: 'yes' });
    expect(first.replies).toEqual([
      expect.objectContaining({
        content: 'replies:ban_user.ballot_cast_yes',
        flags: MessageFlags.Ephemeral,
      }),
    ]);
    expect(first.updates).toEqual([]);
    await h.press('no', VOTER);
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({ [VOTER]: 'no' });
    const withdrawn = await h.press('no', VOTER);
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({});
    expect(withdrawn.replies.at(-1)?.content).toBe('replies:ban_user.ballot_retracted');
  });

  it('redraws the card once per burst of ballots, from the stored tally, as V2', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.votes.seed(openVote());
      const voters = ['100000000000000011', '100000000000000012', '100000000000000013'];
      for (const voter of voters) {
        expect((await h.press('yes', voter)).replies.at(-1)?.content).toBe(
          'replies:ban_user.ballot_cast_yes',
        );
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(h.edit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(h.edit).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.edit).toHaveBeenCalledTimes(2);

      const card = h.edit.mock.calls.at(-1)?.[0] as Update;
      expect(card).toMatchObject({
        content: '',
        embeds: [],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
      expect(v2Text(card)).toContain('-# Burn!');
      expect(v2Text(card)).toContain('replies:ban_user.votes');
      expect(v2Buttons(card).every((button) => !button.disabled)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects the target, bots and members without a frozen voter role', async () => {
    const h = harness();
    h.votes.seed(openVote());
    expect((await h.press('yes', TARGET)).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_not_eligible',
    );
    expect((await h.press('no', VOTER, { bot: true })).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_not_eligible',
    );
    h.votes.seed(openVote({ voterRoleIds: ['role-1'] }));
    expect(
      (await h.press('yes', VOTER, { member: { roles: ['other'] } })).replies.at(-1)?.content,
    ).toBe('replies:ban_user.ballot_not_eligible');
    await h.press('yes', VOTER, { member: { roles: ['role-1'] } });
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({ [VOTER]: 'yes' });
  });

  it('refuses ballots after the deadline, on unknown votes and on reaction votes', async () => {
    const h = harness();
    h.votes.seed(openVote({ endsAt: Date.now() - 1 }));
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_closed',
    );
    h.votes.seed(openVote({ ballotMode: 'reaction', ballots: undefined }));
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_stale',
    );
    h.votes.seed(openVote({ kind: 'thread_ban' }));
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_stale',
    );
    h.votes.seed(openVote());
    expect(
      (await h.press('yes', VOTER, { channelId: '100000000000000099' })).replies.at(-1)?.content,
    ).toBe('replies:ban_user.ballot_stale');
    h.votes.votes.clear();
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_stale',
    );
    expect(
      (await h.press('yes', VOTER, { customId: 'ban_vote|maybe|x' })).replies.at(-1)?.content,
    ).toBe('replies:ban_user.ballot_stale');
  });

  it.each([
    ['the initiator', INITIATOR, undefined],
    ['a bot admin', 'admin', undefined],
  ] as const)('lets %s cancel and names them on the card', async (_who, userId, permissions) => {
    const h = harness();
    h.votes.seed(openVote({ ballots: { [VOTER]: 'yes' } }));
    const sink = await h.press('cancel', userId, permissions ? { permissions } : {});
    expect(h.votes.votes.get(VOTE_ID)?.status).toBe('cancelled');
    expect(sink.deferUpdates).toHaveLength(1);
    const update = sink.editReplies.at(-1) as Update;
    expect(update).toMatchObject({ content: '', flags: MessageFlags.IsComponentsV2 });
    const text = v2Text(update);
    expect(text).toContain('replies:ban_user.result_cancelled');
    expect(text).toContain('replies:ban_user.cancelled_by');
    expect(v2Buttons(update).every((button) => button.disabled)).toBe(true);
  });

  it('refuses cancellation by other members and of closed votes', async () => {
    const h = harness();
    h.votes.seed(openVote());
    expect((await h.press('cancel', VOTER)).replies.at(-1)?.content).toBe(
      'replies:ban_user.cancel_forbidden',
    );
    expect(
      (
        await h.press('cancel', VOTER, { permissions: [PermissionFlagsBits.ModerateMembers] })
      ).replies.at(-1)?.content,
    ).toBe('replies:ban_user.cancel_forbidden');
    h.votes.seed(openVote({ status: 'passed' }));
    expect((await h.press('cancel', INITIATOR)).replies.at(-1)?.content).toBe(
      'replies:ban_user.ballot_closed',
    );
  });

  it('reports a missing database and failures without editing the card', async () => {
    const h = harness();
    const { bot } = buildFakeBot({ clientId: 'bot-1', getRepos: () => undefined });
    const offline = newInteractionSink();
    await new BanVoteButton().execute(
      buildButtonInteraction({
        customId: `ban_vote|yes|${VOTE_ID}`,
        userId: VOTER,
        guildId: GUILD,
        channel: { id: CHANNEL } as never,
        sink: offline,
      }),
      bot,
    );
    expect(offline.replies.at(-1)?.content).toBe('replies:ban_user.unavailable');
    vi.spyOn(h.votes, 'find').mockRejectedValue(new Error('down'));
    const failed = await h.press('yes', VOTER);
    expect(failed.replies.at(-1)).toMatchObject({
      content: 'replies:ban_user.ballot_failed',
      flags: MessageFlags.Ephemeral,
    });
    expect(failed.updates).toEqual([]);
  });
});
