/* eslint-disable import-x/first */
import { ChannelType, Collection, MessageFlags } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scheduled: Array<{ when: Date }> = [];
vi.mock('node-schedule', () => ({
  default: {
    scheduleJob: (when: Date) => {
      scheduled.push({ when });
      return { cancel: vi.fn() };
    },
  },
}));

import ThreadCommand from '../../../src/handlers/commands/thread';
import VoteBanAction from '../../../src/handlers/commands/thread/actions/voteban';
import ThreadVoteButton from '../../../src/handlers/buttons/thread_vote';
import { featureForInteraction } from '../../../src/application/guild-settings/feature-gate';
import {
  defaultGuildSettings,
  FEATURES,
  type GuildSettings,
  type OperatorCapabilities,
} from '../../../src/core/guild-settings';
import { ok } from '../../../src/core/result';
import type { ThreadBanVote } from '../../../src/persistence/repositories/moderation-vote.repo';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { FakeModerationVoteRepo } from '../../fixtures/moderation-vote-repo';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import { batchAwareMemberFetch } from '../../fixtures/discord/member-builder';
import { v2Buttons } from '../../fixtures/v2-card';

const GUILD = '100000000000000001';
const THREAD = '100000000000000002';
const OWNER = '100000000000000003';
const TARGET = '100000000000000004';
const INITIATOR = '100000000000000005';
const VOTER = '100000000000000006';
const VOTE_ID = 'b'.repeat(24);

const settingsWith = (patch: Partial<GuildSettings['threadVote']> = {}): GuildSettings => {
  const capabilities: OperatorCapabilities = {
    features: Object.fromEntries(FEATURES.map((name) => [name, true])) as never,
    socialProviders: [],
    maxRandomProbability: 1,
    minCooldownSeconds: 0,
    maxPreviewUrls: 5,
  };
  const settings = defaultGuildSettings(capabilities);
  settings.threadVote = { ...settings.threadVote, thresholdMode: 'fixed', ...patch };
  return settings;
};

interface Options {
  readonly settings?: GuildSettings;
  readonly blocked?: readonly string[];
  readonly managers?: readonly string[];
  readonly departed?: readonly string[];
  readonly canView?: boolean;
  readonly botPermitted?: boolean;
  readonly history?: () => Promise<Collection<string, unknown>>;
}

const harness = (options: Options = {}) => {
  const votes = new FakeModerationVoteRepo();
  const threadRepo = {
    isBlocked: vi.fn(async (_b: string, _t: string, user: string) =>
      ok((options.blocked ?? []).includes(user)),
    ),
    listBlocked: vi.fn(async () => ok((options.blocked ?? []).map((userId) => ({ userId })))),
    isManager: vi.fn(async (_b: string, _t: string, user: string) =>
      ok((options.managers ?? []).includes(user)),
    ),
  };
  const guild = buildGuild({ id: GUILD });
  Object.assign(guild.members, {
    fetch: vi.fn(
      batchAwareMemberFetch(async (user: string) => {
        if ((options.departed ?? []).includes(user))
          throw Object.assign(new Error(), { code: 10007 });
        return { id: user, user: { id: user, bot: false }, roles: { cache: new Map() } };
      }),
    ),
    fetchMe: vi.fn(async () => ({ id: 'me' })),
  });
  const card = { id: 'card' };
  const send = vi.fn(async (_view: unknown) => card);
  const thread = {
    id: THREAD,
    guildId: GUILD,
    guild,
    ownerId: OWNER,
    parentId: null,
    type: ChannelType.PublicThread,
    isThread: () => true,
    isSendable: () => true,
    fetch: async () => thread,
    permissionsFor: (who: { id: string }) => ({
      has: () => (who.id === 'me' ? (options.botPermitted ?? true) : (options.canView ?? true)),
    }),
    messages: { fetch: vi.fn(options.history ?? (async () => new Collection())) },
    send,
  };
  const settings = options.settings ?? settingsWith();
  const repos = { moderationVote: votes, threadModeration: threadRepo };
  // The vote card as the coalesced redraw reaches it, through the client's channel cache.
  const cardEdit = vi.fn(async (_view: unknown) => undefined);
  const cardChannels = new Map([
    [
      THREAD,
      { id: THREAD, isSendable: () => true, messages: { fetch: async () => ({ edit: cardEdit }) } },
    ],
  ]);
  const { bot } = buildFakeBot({
    clientId: 'bot-1',
    threadModerationEnabled: true,
    isAdmin: (id: string) => id === 'admin',
    getRepos: () => repos,
    guildRegistry: { getRepos: () => repos, listGuildIds: () => [GUILD] },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    guildSettings: { get: () => ({ settings }), isEnabled: () => true },
    client: { guilds: { cache: new Map() }, channels: { cache: cardChannels } },
  });
  const run = async (targetId: string, userId = INITIATOR, extra: Record<string, string> = {}) => {
    const sink = newInteractionSink();
    const interaction = buildChatInputInteraction({
      userId,
      guild,
      channel: thread as never,
      options: { user: targetId, ...extra },
      sink,
    });
    await new VoteBanAction().execute(interaction, bot);
    return sink;
  };
  const press = async (action: string, userId: string, member: unknown = null) => {
    const sink = newInteractionSink();
    const interaction = buildButtonInteraction({
      customId: `thread_vote|${action}|${VOTE_ID}`,
      userId,
      guild,
      channel: thread as never,
      member: member as never,
      sink,
    });
    await new ThreadVoteButton().execute(interaction, bot);
    return sink;
  };
  return { votes, threadRepo, send, run, press, thread, settings, cardEdit };
};

const openVote = (overrides: Partial<ThreadBanVote> = {}): ThreadBanVote => ({
  id: VOTE_ID,
  botId: 'bot-1',
  guildId: GUILD,
  channelId: THREAD,
  messageId: 'card',
  kind: 'thread_ban',
  targetId: TARGET,
  initiatorId: INITIATOR,
  threshold: { mode: 'fixed', required: 2 },
  voterRoleIds: [],
  banDurationSeconds: 24 * 3600,
  endsAt: Date.now() + 60_000,
  status: 'open',
  createdAt: Date.now(),
  ballots: {},
  ...overrides,
});

afterEach(() => {
  scheduled.length = 0;
});

describe('/thread voteban', () => {
  it('is routed under /thread and gated by the thread_vote feature', () => {
    const config = new ThreadCommand().config;
    expect(config.subcommands?.map((entry) => entry.name)).toContain('voteban');
    const interaction = {
      isChatInputCommand: () => true,
      isAutocomplete: () => false,
      commandName: 'thread',
      options: { getSubcommand: () => 'voteban', getSubcommandGroup: () => null },
    };
    expect(featureForInteraction(interaction as never)).toBe('thread_vote');
  });

  it('posts a card, stores the frozen settings and schedules the deadline', async () => {
    const h = harness({
      settings: settingsWith({ threshold: 4, voteWindowMinutes: 15, banDurationSeconds: 259_200 }),
    });
    const sink = await h.run(TARGET);
    expect(sink.editReplies.at(-1)?.content).toBe('replies:thread_moderation.voteban_started');
    const [stored] = [...h.votes.votes.values()];
    expect(stored).toMatchObject({
      kind: 'thread_ban',
      channelId: THREAD,
      messageId: 'card',
      targetId: TARGET,
      initiatorId: INITIATOR,
      threshold: { mode: 'fixed', required: 4 },
      banDurationSeconds: 259_200,
      status: 'open',
    });
    expect(stored!.endsAt - stored!.createdAt).toBe(15 * 60_000);
    expect(h.threadRepo.isBlocked).toHaveBeenCalledWith(
      'bot-1',
      THREAD,
      INITIATOR,
      stored!.createdAt,
    );
    expect(scheduled).toHaveLength(1);
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({ allowedMentions: { parse: [] } }),
    );
  });

  it.each([
    ['1s', 1],
    ['90s', 90],
    ['6h', 21_600],
    ['1h30m', 5400],
    ['7d', 604_800],
  ])('lets the initiator choose a %s ban', async (duration, stored) => {
    const h = harness({ settings: settingsWith({ banDurationSeconds: 259_200 }) });
    await h.run(TARGET, INITIATOR, { duration });
    expect([...h.votes.votes.values()][0]).toMatchObject({ banDurationSeconds: stored });
    expect(h.settings.threadVote.banDurationSeconds).toBe(259_200);
  });

  it.each(['0s', '8d', '7d1s', '6', 'soon'])(
    'refuses the ban length %s without starting a vote',
    async (duration) => {
      const h = harness();
      const sink = await h.run(TARGET, INITIATOR, { duration });
      expect(sink.editReplies.at(-1)?.content).toBe(
        'replies:thread_moderation.voteban_invalid_duration',
      );
      expect(h.votes.votes.size).toBe(0);
      expect(h.send).not.toHaveBeenCalled();
    },
  );

  it('derives a dynamic threshold from seven days of thread activity', async () => {
    const message = (index: number, author: string) => [
      String(900000000000000000n + BigInt(index)),
      {
        id: String(900000000000000000n + BigInt(index)),
        author: { id: author, bot: false },
        webhookId: null,
        system: false,
        createdTimestamp: Date.now() - 86_400_000,
      },
    ];
    const authors = ['a', 'b', 'c', 'd', 'e', 'f', 'g', TARGET, 'banned'];
    const h = harness({
      settings: settingsWith({ thresholdMode: 'dynamic', activeRatioPercent: 50 }),
      blocked: ['banned'],
      history: async () => new Collection(authors.map((id, i) => message(i, id) as never)),
    });
    await h.run(TARGET);
    expect([...h.votes.votes.values()][0]?.threshold).toEqual({
      mode: 'dynamic',
      required: 4,
      active: 7,
      activeCapped: false,
      ratioPercent: 50,
    });
  });

  it.each([
    ['outside a thread', {}, 'thread_only'],
    ['against yourself', {}, 'voteban_self'],
    ['by a member who cannot view the thread', { canView: false }, 'voteban_no_access'],
    ['by a banned member', { blocked: [INITIATOR] }, 'blocked'],
    ['against the owner', {}, 'protected_user'],
    ['against a delegated manager', { managers: [TARGET] }, 'protected_user'],
    ['against a banned member', { blocked: [TARGET] }, 'voteban_target_blocked'],
    ['against a departed member', { departed: [TARGET] }, 'voteban_target_left'],
    ['without bot permissions', { botPermitted: false }, 'voteban_missing_permissions'],
    [
      'when activity cannot be read',
      {
        settings: settingsWith({ thresholdMode: 'dynamic' }),
        history: async () => Promise.reject(new Error('Missing Access')),
      },
      'voteban_activity_unavailable',
    ],
  ] as const)('refuses to start %s', async (label, options, key) => {
    const h = harness(options);
    if (label === 'outside a thread') Object.assign(h.thread, { isThread: () => false });
    const target =
      label === 'against yourself' ? INITIATOR : label === 'against the owner' ? OWNER : TARGET;
    const sink = await h.run(target);
    expect(sink.editReplies.at(-1)?.content).toBe(`replies:thread_moderation.${key}`);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.votes.votes.size).toBe(0);
  });

  it('allows one open vote per target and per initiator, and a cooldown after failure', async () => {
    const h = harness();
    h.votes.seed(openVote());
    expect((await h.run(TARGET, VOTER)).editReplies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_target_busy',
    );
    expect((await h.run('100000000000000009')).editReplies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_initiator_busy',
    );
    h.votes.seed(openVote({ status: 'failed', closedAt: Date.now() - 60_000 }));
    expect((await h.run(TARGET, VOTER)).editReplies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_cooldown',
    );
  });
});

describe('thread vote buttons', () => {
  it('casts, switches and withdraws a ballot, answering privately at once', async () => {
    const h = harness();
    h.votes.seed(openVote());
    const first = await h.press('yes', VOTER);
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({ [VOTER]: 'yes' });
    expect(first.updates).toEqual([]);
    expect(first.replies).toEqual([
      expect.objectContaining({
        content: 'replies:thread_moderation.voteban_cast_yes',
        flags: MessageFlags.Ephemeral,
      }),
    ]);
    await h.press('no', VOTER);
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({ [VOTER]: 'no' });
    const withdrawn = await h.press('no', VOTER);
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({});
    expect(withdrawn.replies.at(-1)?.content).toBe('replies:thread_moderation.voteban_retracted');
  });

  it('redraws the card once per burst of ballots, with its buttons still enabled', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.votes.seed(openVote());
      for (const voter of ['100000000000000011', '100000000000000012', '100000000000000013']) {
        await h.press('yes', voter);
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(h.cardEdit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(h.cardEdit).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.cardEdit).toHaveBeenCalledTimes(2);
      const card = h.cardEdit.mock.calls.at(-1)?.[0] as Parameters<typeof v2Buttons>[0];
      expect(v2Buttons(card).every((button) => !button.disabled)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects the target, banned members and members without a voter role', async () => {
    const h = harness({ blocked: [VOTER] });
    h.votes.seed(openVote({ voterRoleIds: [] }));
    expect((await h.press('yes', TARGET)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_not_eligible',
    );
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_not_eligible',
    );
    h.votes.seed(openVote({ voterRoleIds: ['role-1'] }));
    expect(
      (await h.press('yes', '100000000000000010', { roles: ['other'] })).replies.at(-1)?.content,
    ).toBe('replies:thread_moderation.voteban_not_eligible');
    await h.press('yes', '100000000000000011', { roles: ['role-1'] });
    expect(h.votes.votes.get(VOTE_ID)?.ballots).toEqual({ '100000000000000011': 'yes' });
    expect(h.threadRepo.isBlocked).toHaveBeenLastCalledWith(
      'bot-1',
      THREAD,
      '100000000000000011',
      expect.any(Number),
    );
  });

  it('refuses ballots after the deadline and on unknown votes', async () => {
    const h = harness();
    h.votes.seed(openVote({ endsAt: Date.now() - 1 }));
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_closed',
    );
    h.votes.votes.clear();
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_stale',
    );
  });

  it.each([INITIATOR, OWNER, 'admin', 'manager'])('lets %s cancel the vote', async (userId) => {
    const h = harness({ managers: ['manager'] });
    h.votes.seed(openVote());
    const sink = await h.press('cancel', userId);
    expect(h.votes.votes.get(VOTE_ID)?.status).toBe('cancelled');
    expect(sink.deferUpdates).toHaveLength(1);
    expect(sink.editReplies).toHaveLength(1);
    expect(v2Buttons(sink.editReplies[0] as never).every((button) => button.disabled)).toBe(true);
  });

  it('refuses cancellation by other members and of closed votes', async () => {
    const h = harness();
    h.votes.seed(openVote());
    expect((await h.press('cancel', VOTER)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_cancel_forbidden',
    );
    h.votes.seed(openVote({ status: 'passed' }));
    expect((await h.press('cancel', INITIATOR)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_closed',
    );
  });
});

describe('thread vote button edge paths', () => {
  it('rejects malformed IDs, missing databases and votes from other threads', async () => {
    const h = harness();
    const sink = newInteractionSink();
    const malformed = buildButtonInteraction({
      customId: 'thread_vote|maybe|x',
      userId: VOTER,
      channel: h.thread as never,
      sink,
    });
    const { bot } = buildFakeBot({ clientId: 'bot-1', getRepos: () => undefined });
    await new ThreadVoteButton().execute(malformed, bot);
    expect(sink.replies.at(-1)?.content).toBe('replies:thread_moderation.voteban_stale');
    const offline = newInteractionSink();
    await new ThreadVoteButton().execute(
      buildButtonInteraction({
        customId: `thread_vote|yes|${VOTE_ID}`,
        userId: VOTER,
        guildId: GUILD,
        channel: h.thread as never,
        sink: offline,
      }),
      bot,
    );
    expect(offline.replies.at(-1)?.content).toBe('replies:thread_moderation.unavailable');
    h.votes.seed(openVote({ channelId: '100000000000000099' }));
    expect((await h.press('yes', VOTER)).replies.at(-1)?.content).toBe(
      'replies:thread_moderation.voteban_stale',
    );
  });

  it('reports database failures with a trace reference', async () => {
    const h = harness();
    vi.spyOn(h.votes, 'find').mockRejectedValue(new Error('down'));
    const sink = await h.press('yes', VOTER);
    expect(sink.replies.at(-1)?.content).toBe('replies:thread_moderation.voteban_failed');
  });
});
