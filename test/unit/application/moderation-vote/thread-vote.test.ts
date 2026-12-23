import { ButtonStyle, ChannelType, MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { ModerationVoteDeps } from '../../../../src/application/moderation-vote/deps';
import {
  moderationVoteJobKey,
  settleModerationVote,
} from '../../../../src/application/moderation-vote/service';
import { requestVoteCardRefresh } from '../../../../src/application/moderation-vote/card-refresh';
import { echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { isEligibleVoter, rawTally } from '../../../../src/application/moderation-vote/ballots';
import { threadVoteTargetRefusal } from '../../../../src/application/moderation-vote/thread-vote';
import { buildThreadVoteCard } from '../../../../src/application/moderation-vote/thread-vote-view';
import { v2Message } from '../../../../src/infra/discord/v2';
import { err, ok, type Result } from '../../../../src/core/result';
import type { DatabaseError } from '../../../../src/core/errors';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import type { ThreadBanVote } from '../../../../src/persistence/repositories/moderation-vote.repo';
import { FakeModerationVoteRepo } from '../../../fixtures/moderation-vote-repo';
import { echoTranslator, spyLogger } from '../../../fixtures/runtime';
import { v2Buttons, v2Text } from '../../../fixtures/discord/v2-card';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';
import { MemberPunishments } from '../../../../src/application/moderation-vote/member-punishments';
import { batchAwareMemberFetch } from '../../../fixtures/discord/member-builder';

const GUILD = '100000000000000001';
const THREAD = '100000000000000002';
const OWNER = '100000000000000003';
const TARGET = '100000000000000004';
const NOW = 50_000_000;
const HOUR = 60 * 60 * 1000;

/** Records each key with its parameters so tests can assert the rendered values. */
const paramTranslator = () => {
  const translator = echoTranslator();
  return { ...translator, t: vi.fn(translator.t) };
};
const voter = (index: number): string => String(200000000000000000n + BigInt(index));

const vote = (overrides: Partial<ThreadBanVote> = {}): ThreadBanVote => ({
  id: 'a'.repeat(24),
  botId: 'bot-1',
  guildId: GUILD,
  channelId: THREAD,
  messageId: 'card',
  kind: 'thread_ban',
  targetId: TARGET,
  initiatorId: voter(0),
  threshold: { mode: 'dynamic', required: 3, active: 9, activeCapped: false, ratioPercent: 30 },
  voterRoleIds: [],
  banDurationSeconds: 24 * 3600,
  endsAt: NOW - 1,
  status: 'open',
  createdAt: NOW - 600_000,
  ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'no' },
  ...overrides,
});

interface HarnessOptions {
  readonly departed?: readonly string[];
  readonly bots?: readonly string[];
  readonly roles?: Readonly<Record<string, readonly string[]>>;
  readonly blocked?: readonly string[];
  readonly managers?: readonly string[];
  readonly enabled?: boolean;
  readonly permitted?: boolean;
  readonly cardMissing?: boolean;
}

const harness = (options: HarnessOptions = {}) => {
  const repo = new FakeModerationVoteRepo();
  const setBlocked = vi.fn(async (): Promise<Result<void, DatabaseError>> => ok(undefined));
  const blockUntil = vi.fn(
    async (
      _bot: string,
      _thread: string,
      _user: string,
      until: number,
    ): Promise<Result<number | 'permanent', DatabaseError>> => ok(until),
  );
  const threadRepo = {
    listBlocked: vi.fn(async () => ok((options.blocked ?? []).map((userId) => ({ userId })))),
    isBlocked: vi.fn(async (_bot: string, _thread: string, user: string) =>
      ok((options.blocked ?? []).includes(user)),
    ),
    isManager: vi.fn(async (_bot: string, _thread: string, user: string) =>
      ok((options.managers ?? []).includes(user)),
    ),
    setBlocked,
    blockUntil,
  };
  const members = {
    me: { id: 'bot-1' },
    fetch: vi.fn(
      batchAwareMemberFetch(async (user: string) => {
        if ((options.departed ?? []).includes(user))
          throw Object.assign(new Error(), { code: 10007 });
        return {
          id: user,
          user: { id: user, bot: (options.bots ?? []).includes(user) },
          roles: { cache: new Map((options.roles?.[user] ?? []).map((id) => [id, {}])) },
        };
      }),
    ),
  };
  const edit = vi.fn(async () => undefined);
  const send = vi.fn(async (_view: unknown) => undefined);
  const guild = {
    id: GUILD,
    members,
    channels: { cache: new Map(), fetch: vi.fn() },
  };
  const thread = {
    id: THREAD,
    guildId: GUILD,
    guild,
    ownerId: OWNER,
    parentId: null,
    type: ChannelType.PublicThread,
    isThread: () => true,
    permissionsFor: () => ({ has: () => options.permitted ?? true }),
    messages: {
      fetch: vi.fn(async () => {
        if (options.cardMissing) throw new Error('Unknown Message');
        return { edit };
      }),
    },
    send,
  };
  guild.channels.fetch.mockResolvedValue(thread);
  const deps: ModerationVoteDeps = {
    client: {
      guilds: { cache: new Map([[GUILD, guild]]) },
      channels: { cache: new Map() },
    } as never,
    botId: 'bot-1',
    registry: {
      getRepos: () => ({ moderationVote: repo, threadModeration: threadRepo as never }),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    punishments: new MemberPunishments(() => NOW),
    logger: spyLogger(),
    translator: echoTranslator(),
    settings: {
      get: () => undefined,
      isEnabled: vi.fn(() => options.enabled ?? true),
    },
    personaName: () => 'Persona',
    isAdmin: (id) => id === 'admin',
    threadModerationEnabled: true,
    now: () => NOW,
  };
  return { deps, repo, setBlocked, blockUntil, edit, send, threadRepo, thread };
};

const card = (...args: Parameters<typeof buildThreadVoteCard>) =>
  v2Message([buildThreadVoteCard(...args)]);

/** The text of the first edit, which must convert the card to Components V2. */
const resultOf = (edit: ReturnType<typeof vi.fn>): string => {
  const view = edit.mock.calls[0]?.[0] as Parameters<typeof v2Text>[0] & {
    content?: string;
    embeds?: unknown[];
    flags?: number;
  };
  expect(view).toMatchObject({ content: '', embeds: [], flags: MessageFlags.IsComponentsV2 });
  return v2Text(view);
};

describe('thread vote judgement', () => {
  it("bans the target for the vote's ban duration once it passes", async () => {
    const h = harness();
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.blockUntil).toHaveBeenCalledWith('bot-1', THREAD, TARGET, NOW + 24 * HOUR, NOW);
    expect(h.setBlocked).not.toHaveBeenCalled();
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('passed');
    expect(resultOf(h.edit)).toContain('replies:thread_vote.result_passed');
  });

  it('bans for the snapshotted duration and shows when the ban ends', async () => {
    const h = harness();
    const translator = paramTranslator();
    h.repo.seed(
      vote({
        banDurationSeconds: 90,
        ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' },
      }),
    );
    await settleModerationVote({ ...h.deps, translator }, GUILD, 'a'.repeat(24));
    const until = NOW + 90_000;
    expect(h.blockUntil).toHaveBeenCalledWith('bot-1', THREAD, TARGET, until, NOW);
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.result_passed', {
      target: `<@${TARGET}>`,
      until: `<t:${until / 1000}:f> (<t:${until / 1000}:R>)`,
    });
  });

  it('reports the longer existing end or a permanent ban the repository kept', async () => {
    const later = harness();
    const translator = paramTranslator();
    later.blockUntil.mockResolvedValue(ok(NOW + 48 * HOUR));
    later.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote({ ...later.deps, translator }, GUILD, 'a'.repeat(24));
    const seconds = (NOW + 48 * HOUR) / 1000;
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.result_passed', {
      target: `<@${TARGET}>`,
      until: `<t:${seconds}:f> (<t:${seconds}:R>)`,
    });

    const permanent = harness({ blocked: [TARGET] });
    permanent.blockUntil.mockResolvedValue(ok('permanent'));
    permanent.repo.seed(
      vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }),
    );
    await settleModerationVote(permanent.deps, GUILD, 'a'.repeat(24));
    expect(permanent.repo.votes.get('a'.repeat(24))?.status).toBe('passed');
    expect(resultOf(permanent.edit)).toContain('replies:thread_vote.result_passed_permanent');
  });

  it('fails on a tie or below the threshold, even with a yes majority of raw ballots', async () => {
    const tie = harness();
    tie.repo.seed(
      vote({
        ballots: {
          [voter(1)]: 'yes',
          [voter(2)]: 'yes',
          [voter(3)]: 'no',
          [voter(4)]: 'no',
        },
      }),
    );
    await settleModerationVote(tie.deps, GUILD, 'a'.repeat(24));
    expect(tie.repo.votes.get('a'.repeat(24))?.status).toBe('failed');
    expect(tie.blockUntil).not.toHaveBeenCalled();

    const few = harness({ departed: [voter(3)] });
    few.repo.seed(vote());
    await settleModerationVote(few.deps, GUILD, 'a'.repeat(24));
    expect(few.repo.votes.get('a'.repeat(24))?.status).toBe('failed');
  });

  it('drops ballots from departed, banned, bot, role-less and target voters', async () => {
    const h = harness({
      departed: [voter(1)],
      blocked: [voter(2)],
      bots: [voter(3)],
      roles: { [voter(5)]: ['role-1'], [voter(6)]: ['role-1'], [voter(7)]: ['role-1'] },
    });
    h.repo.seed(
      vote({
        voterRoleIds: ['role-1'],
        ballots: {
          [voter(1)]: 'yes',
          [voter(2)]: 'yes',
          [voter(3)]: 'yes',
          [voter(4)]: 'yes',
          [TARGET]: 'no',
          [voter(5)]: 'yes',
          [voter(6)]: 'yes',
          [voter(7)]: 'no',
        },
      }),
    );
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('passed');
    expect(resultOf(h.edit)).toContain(
      '**replies:thread_vote.field_valid_votes** replies:thread_vote.votes',
    );
  });

  it.each([
    ['the feature was switched off', { enabled: false }, 'reason_disabled'],
    ['the target became a manager', { managers: [TARGET] }, 'reason_protected'],
    ['the target left', { departed: [TARGET] }, 'reason_target_left'],
    ['the bot lost permissions', { permitted: false }, 'reason_permissions'],
  ] as const)('does not ban when %s', async (_case, options, reason) => {
    const h = harness(options);
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.blockUntil).not.toHaveBeenCalled();
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('cancelled');
    expect(resultOf(h.edit)).toContain(`replies:thread_vote.${reason}`);
  });

  it('reports a failed ban write without claiming a pass', async () => {
    const h = harness();
    h.blockUntil.mockResolvedValue(err(databaseErrorFrom(new Error('down'), { operation: 't' })));
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('cancelled');
    expect(resultOf(h.edit)).toContain('reason_enforcement_failed');
  });

  it('posts the result as a new message when the card was deleted', async () => {
    const h = harness({ cardMissing: true });
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    const posted = h.send.mock.calls[0]?.[0] as Parameters<typeof v2Text>[0];
    expect(posted).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(posted).not.toHaveProperty('content');
    expect(v2Text(posted)).toContain('replies:thread_vote.result_passed');
    expect(v2Buttons(posted)).toEqual([]);
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('passed');
  });
});

describe('thread vote rules', () => {
  it('protects owners, managers, admins, the bot, bots, banned and departed members', async () => {
    const h = harness({
      managers: ['manager'],
      bots: ['other-bot'],
      blocked: ['banned'],
      departed: ['gone'],
    });
    const thread = { id: THREAD, ownerId: OWNER, guild: { members: { fetch: vi.fn() } } };
    const fetch = (await h.deps.client.guilds.cache.get(GUILD))?.members.fetch;
    thread.guild.members.fetch = fetch as never;
    const refusal = (id: string) =>
      threadVoteTargetRefusal(h.deps, h.threadRepo as never, thread as never, id, NOW);
    await expect(refusal(OWNER)).resolves.toBe('protected_user');
    await expect(refusal('admin')).resolves.toBe('protected_user');
    await expect(refusal('bot-1')).resolves.toBe('protected_user');
    await expect(refusal('manager')).resolves.toBe('protected_user');
    await expect(refusal('other-bot')).resolves.toBe('protected_user');
    await expect(refusal('banned')).resolves.toBe('voteban_target_blocked');
    await expect(refusal('gone')).resolves.toBe('voteban_target_left');
    await expect(refusal(TARGET)).resolves.toBeUndefined();
    expect(h.threadRepo.isBlocked).toHaveBeenCalledWith('bot-1', THREAD, TARGET, NOW);
  });

  it('limits ballots to eligible humans other than the target', () => {
    const roleVote = vote({ voterRoleIds: ['role-1'] });
    expect(isEligibleVoter(roleVote, voter(1), false, ['role-1'], new Set())).toBe(true);
    expect(isEligibleVoter(roleVote, voter(1), false, [], new Set())).toBe(false);
    expect(isEligibleVoter(vote(), voter(1), true, [], new Set())).toBe(false);
    expect(isEligibleVoter(vote(), TARGET, false, [], new Set())).toBe(false);
    expect(isEligibleVoter(vote(), voter(1), false, [], new Set([voter(1)]))).toBe(false);
  });
});

describe('thread vote card', () => {
  it('shows the threshold basis and live counts with enabled buttons and no pings', () => {
    const view = card(echoTranslator(), vote());
    const text = v2Text(view);
    expect(text).toContain(
      '**replies:thread_vote.field_threshold** replies:thread_vote.threshold_dynamic',
    );
    expect(text).toContain('**replies:thread_vote.field_ban_duration**');
    expect(text).toContain(`**replies:thread_vote.field_target** <@${TARGET}>`);
    expect(rawTally(vote())).toEqual({ yes: 2, no: 1 });
    const buttons = v2Buttons(view);
    expect(buttons.map((button) => button.custom_id)).toEqual([
      `thread_vote|yes|${'a'.repeat(24)}`,
      `thread_vote|no|${'a'.repeat(24)}`,
      `thread_vote|cancel|${'a'.repeat(24)}`,
    ]);
    expect(buttons.map((button) => button.style)).toEqual([
      ButtonStyle.Success,
      ButtonStyle.Danger,
      ButtonStyle.Secondary,
    ]);
    expect(buttons.every((button) => !button.disabled)).toBe(true);
    expect(view.allowedMentions).toEqual({ parse: [] });
    // The buttons sit inside the container, so the card is one top-level component.
    expect(view.components).toHaveLength(1);
  });

  it('states the snapshotted ban length', () => {
    const translator = paramTranslator();
    buildThreadVoteCard(translator, vote({ banDurationSeconds: (26 * 60 + 5) * 60 + 7 }));
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.ban_days', { count: 1 });
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.ban_hours', { count: 2 });
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.ban_minutes', { count: 5 });
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.ban_seconds', { count: 7 });
    translator.t.mockClear();
    buildThreadVoteCard(translator, vote({ banDurationSeconds: 1800 }));
    expect(translator.t).toHaveBeenCalledWith('replies:thread_vote.ban_minutes', { count: 30 });
    expect(translator.t).not.toHaveBeenCalledWith('replies:thread_vote.ban_hours', {
      count: expect.anything(),
    });
  });

  it('disables the buttons and shows the valid counts once closed', () => {
    const view = card(echoTranslator(), vote({ threshold: { mode: 'fixed', required: 5 } }), {
      status: 'failed',
      yes: 1,
      no: 0,
    });
    const buttons = v2Buttons(view);
    expect(buttons).toHaveLength(3);
    expect(buttons.every((button) => button.disabled)).toBe(true);
    const text = v2Text(view);
    expect(text).toContain('replies:thread_vote.field_valid_votes');
    expect(text).toContain('replies:thread_vote.threshold_fixed');
    expect(text).toContain('replies:thread_vote.result_failed');
  });
});

describe('thread vote judgement edge paths', () => {
  it('closes as cancelled when the thread is gone', async () => {
    const h = harness();
    const guild = h.deps.client.guilds.cache.get(GUILD) as unknown as {
      channels: { fetch: ReturnType<typeof vi.fn> };
    };
    guild.channels.fetch.mockRejectedValue(
      Object.assign(new Error('Unknown Channel'), { code: 10003 }),
    );
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('cancelled');
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('leaves the vote open and retries when Discord fails to return the thread', async () => {
    const h = harness();
    const guild = h.deps.client.guilds.cache.get(GUILD) as unknown as {
      channels: { fetch: ReturnType<typeof vi.fn> };
    };
    guild.channels.fetch.mockRejectedValueOnce(
      Object.assign(new Error('Internal Server Error'), { status: 500 }),
    );
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('open');
    expect(h.blockUntil).not.toHaveBeenCalled();
    expect(h.edit).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    const retry = h.deps.jobMap.get(moderationVoteJobKey('a'.repeat(24)));
    expect(retry).toBeDefined();
    retry?.cancel();
  });

  it('announces a judgement failure on the card and closes the vote as cancelled', async () => {
    const h = harness();
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes' } }));
    const deps = {
      ...h.deps,
      registry: {
        ...h.deps.registry,
        getRepos: () => ({ moderationVote: h.repo, threadModeration: undefined as never }),
      },
    };
    await settleModerationVote(deps, GUILD, 'a'.repeat(24));
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('cancelled');
    expect(resultOf(h.edit)).toContain('reason_judgement_failed');
    expect(h.deps.logger.error).toHaveBeenCalled();
  });

  it('posts a new result when the card was never bound and logs a failed post', async () => {
    const h = harness();
    h.send.mockRejectedValue(new Error('Missing Access'));
    h.repo.seed(vote({ messageId: null }));
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.send).toHaveBeenCalled();
    expect(h.deps.logger.error).toHaveBeenCalled();
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('passed');
  });

  it('does not ban when thread moderation is off for the bot', async () => {
    const h = harness();
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote(
      { ...h.deps, threadModerationEnabled: false, settings: undefined },
      GUILD,
      'a'.repeat(24),
    );
    expect(h.blockUntil).not.toHaveBeenCalled();
    expect(resultOf(h.edit)).toContain('reason_disabled');
  });

  it('treats an already banned target as enforced', async () => {
    const h = harness({ blocked: [TARGET] });
    h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
    await settleModerationVote(h.deps, GUILD, 'a'.repeat(24));
    expect(h.repo.votes.get('a'.repeat(24))?.status).toBe('passed');
  });

  it('shows a capped activity count as a lower bound', () => {
    const view = card(
      echoTranslator(),
      vote({ threshold: { mode: 'dynamic', required: 300, active: 1000, activeCapped: true } }),
    );
    expect(v2Text(view)).toContain('replies:thread_vote.threshold_dynamic_capped');
  });
});

describe('thread vote card redraws', () => {
  const ID = 'a'.repeat(24);
  const render = (latest: ThreadBanVote) => buildThreadVoteCard(echoTranslator(), latest);
  const lastEdit = (edit: ReturnType<typeof vi.fn>) =>
    edit.mock.calls.at(-1)?.[0] as Parameters<typeof v2Buttons>[0];

  it('lands the result after a ballot redraw in flight and never redraws the card as open', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.deps.client.channels.cache.set(THREAD, { ...h.thread, isSendable: () => true } as never);
      h.repo.seed(vote({ ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'yes' } }));
      let release: () => void = () => undefined;
      h.edit.mockImplementationOnce(
        () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
      );
      requestVoteCardRefresh(h.deps, GUILD, ID, 'thread_ban', render);
      requestVoteCardRefresh(h.deps, GUILD, ID, 'thread_ban', render);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.edit).toHaveBeenCalledTimes(1);

      const judging = settleModerationVote(h.deps, GUILD, ID);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.edit).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(0);
      await judging;
      expect(h.edit).toHaveBeenCalledTimes(2);

      // A ballot accepted just before the judgement asks for a redraw after it.
      requestVoteCardRefresh(h.deps, GUILD, ID, 'thread_ban', render);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.edit).toHaveBeenCalledTimes(2);
      expect(h.repo.votes.get(ID)?.status).toBe('passed');
      expect(v2Buttons(lastEdit(h.edit)).every((button) => button.disabled)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces a burst of ballots into a leading and a trailing redraw of the stored tally', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.deps.client.channels.cache.set(THREAD, { ...h.thread, isSendable: () => true } as never);
      h.repo.seed(vote({ endsAt: NOW + HOUR, ballots: {} }));
      const counted = (latest: ThreadBanVote) =>
        buildThreadVoteCard(echoTranslatorWithParams(), latest);
      for (let i = 1; i <= 4; i += 1) {
        await h.repo.castBallot('bot-1', ID, voter(i), 'yes', NOW);
        requestVoteCardRefresh(h.deps, GUILD, ID, 'thread_ban', counted);
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(h.edit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(h.edit).toHaveBeenCalledTimes(2);
      expect(v2Text(lastEdit(h.edit))).toContain('replies:thread_vote.votes:{"yes":4,"no":0}');
      expect(v2Buttons(lastEdit(h.edit)).every((button) => !button.disabled)).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.edit).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
