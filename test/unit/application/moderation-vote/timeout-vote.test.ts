/* eslint-disable import-x/first */
import {
  ButtonStyle,
  Collection,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scheduled: Array<{ when: Date; run: () => void }> = [];
vi.mock('node-schedule', () => ({
  default: {
    scheduleJob: (when: Date, run: () => void) => {
      scheduled.push({ when, run });
      return { cancel: vi.fn() };
    },
  },
}));

import type { ModerationVoteDeps } from '../../../../src/application/moderation-vote/deps';
import {
  cancelModerationVote,
  rebootModerationVotes,
  settleModerationVote,
} from '../../../../src/application/moderation-vote/service';
import { requestVoteCardRefresh } from '../../../../src/application/moderation-vote/card-refresh';
import { TIMEOUT_VOTE_GRACE_MS } from '../../../../src/application/moderation-vote/timeout-vote';
import {
  buildTimeoutVoteCard,
  buildTimeoutVoteLine,
  timeoutVotePasses,
} from '../../../../src/application/moderation-vote/timeout-vote-view';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';
import { v2Message } from '../../../../src/infra/discord/v2';
import type { ModerationVote } from '../../../../src/persistence/repositories/moderation-vote.repo';
import { FakeModerationVoteRepo } from '../../../fixtures/moderation-vote-repo';
import { echoTranslator, spyLogger } from '../../../fixtures/runtime';
import { v2Accent, v2Buttons, v2Text } from '../../../fixtures/v2-card';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';
import { MemberPunishments } from '../../../../src/application/moderation-vote/member-punishments';
import { batchAwareMemberFetch } from '../../../fixtures/discord/member-builder';

const GUILD = 'g1';
const NOW = 10_000_000;
const ID = 'b'.repeat(24);
const TARGET = '100000000000000009';
const voter = (index: number): string => String(200000000000000000n + BigInt(index));

const paramTranslator = () => {
  const translator = echoTranslator();
  return { ...translator, t: vi.fn(translator.t) };
};

const vote = (overrides: Partial<ModerationVote> = {}): ModerationVote => ({
  id: ID,
  botId: 'bot-1',
  guildId: GUILD,
  channelId: 'c1',
  messageId: 'card',
  kind: 'timeout',
  ballotMode: 'button',
  targetId: TARGET,
  initiatorId: voter(0),
  threshold: { mode: 'fixed', required: 2 },
  voterRoleIds: [],
  durationMinutes: 3,
  endsAt: NOW - 1000,
  status: 'open',
  createdAt: NOW - 61_000,
  ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'no' },
  ...overrides,
});

interface HarnessOptions {
  readonly departed?: readonly string[];
  readonly bots?: readonly string[];
  readonly roles?: Readonly<Record<string, readonly string[]>>;
  readonly enabled?: boolean;
  readonly cardMissing?: boolean;
  readonly moderatable?: boolean;
  readonly savedVoterRoles?: readonly string[];
  /** Whether the bot holds Manage Messages at guild level, for message bans. */
  readonly manageMessages?: boolean;
  readonly admins?: readonly string[];
}

const harness = (options: HarnessOptions = {}) => {
  const repo = new FakeModerationVoteRepo();
  const timeout = vi.fn(async () => undefined);
  const target = {
    id: TARGET,
    moderatable: options.moderatable ?? true,
    timeout,
    user: { id: TARGET, bot: false },
    roles: { cache: new Map() },
  };
  const edit = vi.fn(async (_view: unknown) => undefined);
  const reply = vi.fn(async () => undefined);
  const send = vi.fn(async (_view: unknown) => undefined);
  const fetchMessage = vi.fn(async () => {
    if (options.cardMissing) throw new Error('Unknown Message');
    return { edit, reply, reactions: { resolve: () => null } };
  });
  const channel = { id: 'c1', isSendable: () => true, send, messages: { fetch: fetchMessage } };
  const members = {
    me: {
      permissions: new PermissionsBitField(
        options.manageMessages ? [PermissionFlagsBits.ManageMessages] : [],
      ),
    },
    fetch: vi.fn(
      batchAwareMemberFetch(async (user: string) => {
        if (user === TARGET) return target;
        if ((options.departed ?? []).includes(user))
          throw Object.assign(new Error('Unknown Member'), { code: 10007 });
        return {
          id: user,
          user: { id: user, bot: (options.bots ?? []).includes(user) },
          roles: { cache: new Map((options.roles?.[user] ?? []).map((id) => [id, {}])) },
        };
      }),
    ),
  };
  const guild = { id: GUILD, channels: { cache: new Map() }, members };
  const enabled = vi.fn(() => options.enabled ?? true);
  const deps: ModerationVoteDeps = {
    client: {
      guilds: { cache: new Map([[GUILD, guild]]), fetch: vi.fn(async () => null) },
      channels: { cache: new Map([['c1', channel]]) },
    } as never,
    botId: 'bot-1',
    registry: {
      getRepos: () => ({ moderationVote: repo, threadModeration: {} as never }),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    punishments: new MemberPunishments(() => NOW),
    logger: spyLogger(),
    translator: echoTranslator(),
    settings: {
      get: () =>
        ({
          settings: { moderationVote: { voterRoleIds: [...(options.savedVoterRoles ?? [])] } },
        }) as never,
      isEnabled: enabled,
    },
    personaName: () => 'Persona',
    isAdmin: (userId) => (options.admins ?? []).includes(userId),
    threadModerationEnabled: true,
    now: () => NOW,
  };
  return { deps, repo, timeout, edit, reply, send, fetchMessage, members, enabled };
};

type Payload = Parameters<typeof v2Text>[0] & {
  content?: string;
  embeds?: unknown[];
  flags?: number;
  allowedMentions?: unknown;
};

/** The card the judgement edited, which must be a V2 edit that never pings. */
const editedCard = (edit: ReturnType<typeof vi.fn>): Payload => {
  const view = edit.mock.calls[0]?.[0] as Payload;
  expect(view).toMatchObject({
    content: '',
    embeds: [],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
  return view;
};

afterEach(() => {
  scheduled.length = 0;
});

describe('button /ban_user judgement', () => {
  it('times the target out on enough yes ballots and shows the result on the card', async () => {
    const h = harness();
    const translator = paramTranslator();
    h.repo.seed(vote());
    await settleModerationVote({ ...h.deps, translator }, GUILD, ID);
    expect(h.timeout).toHaveBeenCalledWith(180_000, 'replies:ban_user.timeout_reason');
    expect(h.repo.votes.get(ID)).toMatchObject({ status: 'passed', closedAt: NOW });
    const card = editedCard(h.edit);
    expect(v2Text(card)).toContain('replies:ban_user.result_passed');
    expect(v2Text(card)).toContain('**replies:ban_user.field_valid_votes** replies:ban_user.votes');
    expect(v2Accent(card)).toBe(EMBED_COLORS.success);
    expect(v2Buttons(card).every((button) => button.disabled)).toBe(true);
    const until = (NOW + 180_000) / 1000;
    expect(translator.t).toHaveBeenCalledWith(
      'replies:ban_user.result_passed',
      expect.objectContaining({
        target: `<@${TARGET}>`,
        persona: 'Persona',
        until: `<t:${until}:t> (<t:${until}:R>)`,
      }),
    );
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.votes', { yes: 2, no: 1 });
    // The vote never falls back to reactions or a separate reply.
    expect(h.reply).not.toHaveBeenCalled();
  });

  it('fails on a tie even when the yes votes reach the threshold', async () => {
    const h = harness();
    h.repo.seed(
      vote({
        ballots: {
          [voter(1)]: 'yes',
          [voter(2)]: 'yes',
          [voter(3)]: 'no',
          [voter(4)]: 'no',
        },
      }),
    );
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get(ID)?.status).toBe('failed');
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.result_failed');
  });

  it('fails below the threshold even with no opposing votes', async () => {
    const h = harness();
    h.repo.seed(
      vote({
        threshold: { mode: 'fixed', required: 3 },
        ballots: { [voter(1)]: 'yes', [voter(2)]: 'yes' },
      }),
    );
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get(ID)?.status).toBe('failed');
  });

  it('counts only voters who are still members, human and hold a frozen voter role', async () => {
    const h = harness({
      departed: [voter(1)],
      bots: [voter(2)],
      roles: { [voter(4)]: ['role-1'], [voter(5)]: ['role-1'], [voter(6)]: ['other'] },
      savedVoterRoles: ['role-1'],
    });
    const translator = paramTranslator();
    h.repo.seed(
      vote({
        voterRoleIds: ['role-1'],
        ballots: {
          [voter(1)]: 'yes',
          [voter(2)]: 'yes',
          [voter(3)]: 'yes',
          [voter(4)]: 'yes',
          [voter(5)]: 'yes',
          [voter(6)]: 'no',
          [TARGET]: 'no',
        },
      }),
    );
    await settleModerationVote({ ...h.deps, translator }, GUILD, ID);
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.votes', { yes: 2, no: 0 });
    expect(h.repo.votes.get(ID)?.status).toBe('passed');
  });

  it.each([
    ['the feature was switched off', { enabled: false }, 'reason_disabled'],
    ['the voter roles changed', { savedVoterRoles: ['new-role'] }, 'reason_disabled'],
    [
      'the target can be neither timed out nor message-banned',
      { moderatable: false },
      'reason_target_ineligible',
    ],
    ['the target became a bot admin', { admins: [TARGET] }, 'reason_target_ineligible'],
  ] as const)('cancels without a timeout when %s', async (_case, options, reason) => {
    const h = harness(options);
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get(ID)?.status).toBe('cancelled');
    const text = v2Text(editedCard(h.edit));
    expect(text).toContain('replies:ban_user.result_cancelled');
    expect(text).toContain(`replies:ban_user.${reason}`);
  });

  it('cancels when the target left the server', async () => {
    const h = harness();
    h.members.fetch.mockImplementation(
      batchAwareMemberFetch(async (user: string) => {
        if (user === TARGET) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
        return { id: user, user: { id: user, bot: false }, roles: { cache: new Map() } };
      }),
    );
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.repo.votes.get(ID)?.status).toBe('cancelled');
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.reason_target_ineligible');
  });

  it('cancels a pass when moderation is switched off while counting', async () => {
    const h = harness();
    h.enabled.mockReturnValueOnce(true).mockReturnValue(false);
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.timeout).not.toHaveBeenCalled();
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.reason_disabled');
  });

  it('records a pass Discord refused and says no punishment was applied', async () => {
    const h = harness();
    h.timeout.mockRejectedValue(new Error('Missing Permissions'));
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.repo.votes.get(ID)?.status).toBe('passed');
    const text = v2Text(editedCard(h.edit));
    expect(text).toContain('replies:ban_user.result_passed_unapplied');
    expect(text).toContain('replies:ban_user.reason_timeout_refused');
    expect(h.deps.logger.error).toHaveBeenCalled();
  });

  it('cancels a vote restarted more than five minutes late, on its card', async () => {
    const h = harness();
    h.repo.seed(vote({ endsAt: NOW - TIMEOUT_VOTE_GRACE_MS - 1 }));
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get(ID)?.status).toBe('cancelled');
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.reason_expired');
  });

  it('announces a judgement failure on the card and closes the vote as cancelled', async () => {
    const h = harness();
    h.members.fetch.mockRejectedValue(new Error('Service Unavailable'));
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.repo.votes.get(ID)?.status).toBe('cancelled');
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.reason_judgement_failed');
    expect(h.deps.logger.error).toHaveBeenCalled();
  });

  it('posts the result as a new card without buttons when the card is gone', async () => {
    const h = harness({ cardMissing: true });
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    const posted = h.send.mock.calls[0]?.[0] as Payload;
    expect(posted).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(posted).not.toHaveProperty('content');
    expect(v2Text(posted)).toContain('replies:ban_user.result_passed');
    expect(v2Buttons(posted)).toEqual([]);
  });

  it('logs a result that cannot be posted anywhere and still closes the vote', async () => {
    const h = harness();
    h.send.mockRejectedValue(new Error('Missing Access'));
    h.repo.seed(vote({ messageId: null }));
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.send).toHaveBeenCalled();
    expect(h.deps.logger.error).toHaveBeenCalled();
    expect(h.repo.votes.get(ID)?.status).toBe('passed');
  });
});

describe('hybrid /ban_user punishment', () => {
  it('times out a moderatable target, records it and restricts only their interactions', async () => {
    const h = harness({ manageMessages: true });
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, ID);
    expect(h.timeout).toHaveBeenCalledOnce();
    expect(h.repo.votes.get(ID)?.punishment).toEqual({ mode: 'timeout', until: NOW + 180_000 });
    expect(h.deps.punishments.restrictedUntil(GUILD, TARGET)).toBe(NOW + 180_000);
    expect(h.deps.punishments.messagesBlocked(GUILD, TARGET)).toBe(false);
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.result_passed');
  });

  it.each([
    ['cannot be timed out', { moderatable: false, refused: false }],
    ['was refused a timeout by Discord', { moderatable: true, refused: true }],
  ])('message-bans a target that %s', async (_case, { moderatable, refused }) => {
    const h = harness({ manageMessages: true, moderatable });
    if (refused) h.timeout.mockRejectedValue(new Error('Missing Permissions'));
    const translator = paramTranslator();
    h.repo.seed(vote());
    await settleModerationVote({ ...h.deps, translator }, GUILD, ID);
    expect(h.timeout).toHaveBeenCalledTimes(refused ? 1 : 0);
    expect(h.repo.votes.get(ID)).toMatchObject({
      status: 'passed',
      punishment: { mode: 'message_ban', until: NOW + 180_000 },
    });
    expect(h.deps.punishments.messagesBlocked(GUILD, TARGET)).toBe(true);
    expect(h.deps.punishments.messagesBlocked('other-guild', TARGET)).toBe(false);
    const text = v2Text(editedCard(h.edit));
    expect(text).toContain('replies:ban_user.result_passed_message_ban');
    expect(text).not.toContain('reason_timeout_refused');
    const until = (NOW + 180_000) / 1000;
    expect(translator.t).toHaveBeenCalledWith(
      'replies:ban_user.result_passed_message_ban',
      expect.objectContaining({ until: `<t:${until}:t> (<t:${until}:R>)` }),
    );
  });

  it('restores punishments still in force after a restart, for this bot only', async () => {
    const h = harness();
    const passed = { status: 'passed' as const, ballots: {} };
    h.repo.seed(
      vote({
        ...passed,
        id: 'p1',
        punishment: { mode: 'message_ban', until: NOW + 60_000 },
      }),
    );
    h.repo.seed(
      vote({
        ...passed,
        id: 'p2',
        targetId: voter(5),
        punishment: { mode: 'timeout', until: NOW + 60_000 },
      }),
    );
    h.repo.seed(
      vote({
        ...passed,
        id: 'p3',
        targetId: voter(6),
        punishment: { mode: 'message_ban', until: NOW },
      }),
    );
    h.repo.seed(
      vote({
        ...passed,
        id: 'p4',
        botId: 'other-bot',
        targetId: voter(7),
        punishment: { mode: 'message_ban', until: NOW + 60_000 },
      }),
    );
    await rebootModerationVotes(h.deps);
    expect(h.deps.punishments.messagesBlocked(GUILD, TARGET)).toBe(true);
    expect(h.deps.punishments.restrictedUntil(GUILD, voter(5))).toBe(NOW + 60_000);
    expect(h.deps.punishments.messagesBlocked(GUILD, voter(5))).toBe(false);
    expect(h.deps.punishments.restrictedUntil(GUILD, voter(6))).toBeUndefined();
    expect(h.deps.punishments.restrictedUntil(GUILD, voter(7))).toBeUndefined();
  });
});

describe('recovery of /ban_user votes after a restart', () => {
  it('judges a button vote from its stored ballots and a reaction vote from its 👍', async () => {
    const h = harness();
    const reactionReply = vi.fn(async () => undefined);
    const reactionMessage = {
      reply: reactionReply,
      reactions: {
        resolve: () => ({
          count: 3,
          users: {
            fetch: vi.fn(
              async () =>
                new Collection([
                  [voter(7), { id: voter(7), bot: false }],
                  [voter(8), { id: voter(8), bot: false }],
                ]),
            ),
          },
        }),
      },
    };
    h.fetchMessage.mockImplementation(async (id?: unknown) =>
      id === 'legacy-card'
        ? (reactionMessage as never)
        : ({ edit: h.edit, reply: h.reply, reactions: { resolve: () => null } } as never),
    );
    h.repo.seed(vote());
    h.repo.seed(
      vote({
        id: 'c'.repeat(24),
        ballotMode: 'reaction',
        messageId: 'legacy-card',
        ballots: undefined,
      }),
    );
    h.repo.seed(vote({ id: 'd'.repeat(24), endsAt: NOW + 30_000 }));
    await rebootModerationVotes(h.deps);
    await vi.waitFor(() => expect(h.repo.votes.get(ID)?.status).toBe('passed'));
    await vi.waitFor(() => expect(h.repo.votes.get('c'.repeat(24))?.status).toBe('passed'));
    expect(v2Text(editedCard(h.edit))).toContain('replies:ban_user.result_passed');
    expect(reactionReply).toHaveBeenCalledWith('replies:ban_user.timed_out');
    expect(h.timeout).toHaveBeenCalledTimes(2);
    expect(h.repo.votes.get('d'.repeat(24))?.status).toBe('open');
    expect(scheduled.map((job) => job.when)).toEqual([new Date(NOW + 30_000)]);
  });
});

describe('/ban_user card and ping line', () => {
  it('shows the facts, the live tally and Yes/No/Cancel inside one container', () => {
    const translator = paramTranslator();
    const view = v2Message([
      buildTimeoutVoteCard(
        translator,
        vote({ voterRoleIds: ['role-1', 'role-1', 'role-2'] }),
        undefined,
        {
          flavor: 'Burn!',
        },
      ),
    ]);
    expect(view.components).toHaveLength(1);
    expect(view.allowedMentions).toEqual({ parse: [] });
    const text = v2Text(view);
    expect(text).toContain('### replies:ban_user.title');
    expect(text).toContain('replies:ban_user.rule');
    expect(text).toContain(`**replies:ban_user.field_target** <@${TARGET}>`);
    expect(text).toContain(`**replies:ban_user.field_initiator** <@${voter(0)}>`);
    expect(text).toContain('**replies:ban_user.field_voters** <@&role-1> <@&role-2>');
    expect(text).toContain('**replies:ban_user.field_votes** replies:ban_user.votes');
    expect(text).toContain('-# Burn!');
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.votes', { yes: 2, no: 1 });
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.duration_minutes', { count: 3 });
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.rule', { threshold: 2 });
    const buttons = v2Buttons(view);
    expect(buttons.map((button) => button.custom_id)).toEqual([
      `ban_vote|yes|${ID}`,
      `ban_vote|no|${ID}`,
      `ban_vote|cancel|${ID}`,
    ]);
    expect(buttons.map((button) => button.style)).toEqual([
      ButtonStyle.Success,
      ButtonStyle.Danger,
      ButtonStyle.Secondary,
    ]);
    expect(buttons.every((button) => !button.disabled)).toBe(true);
    expect(v2Accent(view)).toBe(EMBED_COLORS.warning);
  });

  it('explains a dynamic threshold and says everyone may vote without voter roles', () => {
    const translator = paramTranslator();
    const text = v2Text(
      v2Message([
        buildTimeoutVoteCard(
          translator,
          vote({
            threshold: {
              mode: 'dynamic',
              required: 4,
              active: 40,
              activeCapped: true,
              ratioPercent: 10,
            },
          }),
        ),
      ]),
    );
    expect(text).toContain('replies:ban_user.threshold_dynamic_capped');
    expect(text).toContain('replies:ban_user.voters_everyone');
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.threshold_dynamic_capped', {
      active: 40,
      ratio: 10,
      threshold: 4,
    });
    buildTimeoutVoteCard(translator, vote({ threshold: { mode: 'fixed', required: 6 } }));
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.threshold_fixed', { threshold: 6 });
  });

  it('names who cancelled and drops the call to vote once closed', () => {
    const view = v2Message([
      buildTimeoutVoteCard(
        echoTranslator(),
        vote(),
        { status: 'cancelled', yes: 2, no: 1, cancelledBy: voter(9) },
        { flavor: 'Burn!' },
      ),
    ]);
    const text = v2Text(view);
    expect(text).toContain('replies:ban_user.cancelled_by');
    expect(text).not.toContain('Burn!');
    expect(v2Accent(view)).toBe(EMBED_COLORS.neutral);
    expect(v2Buttons(view).every((button) => button.disabled)).toBe(true);
  });

  it('pings only the voter roles from a plain line, or sends no line without them', () => {
    const translator = paramTranslator();
    const line = buildTimeoutVoteLine(translator, vote({ voterRoleIds: ['role-1', 'role-1'] }));
    expect(line).toEqual({
      content: 'replies:ban_user.vote_line',
      allowedMentions: { parse: [], roles: ['role-1'] },
    });
    expect(translator.t).toHaveBeenCalledWith('replies:ban_user.vote_line', {
      roles: '<@&role-1>',
      initiator: `<@${voter(0)}>`,
      target: `<@${TARGET}>`,
      duration: 'replies:ban_user.duration_minutes',
      seconds: 60,
    });
    expect(buildTimeoutVoteLine(translator, vote())).toBeUndefined();
  });

  it('passes only with enough yes votes and more yes than no', () => {
    expect(timeoutVotePasses({ yes: 2, no: 0 }, 2)).toBe(true);
    expect(timeoutVotePasses({ yes: 3, no: 2 }, 2)).toBe(true);
    expect(timeoutVotePasses({ yes: 2, no: 2 }, 2)).toBe(false);
    expect(timeoutVotePasses({ yes: 1, no: 0 }, 2)).toBe(false);
  });
});

describe('/ban_user card redraws', () => {
  const render = (latest: ModerationVote) => buildTimeoutVoteCard(echoTranslator(), latest);
  const lastEdit = (edit: ReturnType<typeof vi.fn>) =>
    edit.mock.calls.at(-1)?.[0] as Parameters<typeof v2Buttons>[0];

  it('lands the result after a ballot redraw in flight and never redraws the card as open', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.repo.seed(vote());
      let release: () => void = () => undefined;
      h.edit.mockImplementationOnce(
        () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
      );
      requestVoteCardRefresh(h.deps, GUILD, ID, render);
      requestVoteCardRefresh(h.deps, GUILD, ID, render);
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
      requestVoteCardRefresh(h.deps, GUILD, ID, render);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.edit).toHaveBeenCalledTimes(2);
      expect(h.repo.votes.get(ID)?.status).toBe('passed');
      expect(v2Text(lastEdit(h.edit))).toContain('replies:ban_user.result_passed');
      expect(v2Buttons(lastEdit(h.edit)).every((button) => button.disabled)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the card of a vote cancelled before a pending redraw to the cancellation', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.repo.seed(vote({ endsAt: NOW + 60_000 }));
      requestVoteCardRefresh(h.deps, GUILD, ID, render);
      await vi.advanceTimersByTimeAsync(0);
      requestVoteCardRefresh(h.deps, GUILD, ID, render);
      await cancelModerationVote(h.deps, { id: ID, guildId: GUILD });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.edit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
