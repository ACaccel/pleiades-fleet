/**
 * `/ban_user` failure handling.
 *
 * Two failures used to vanish: a rejected `member.timeout` was caught by
 * a bare `catch {}`, and the scheduled judgement's rejection escaped as a
 * detached `unhandledRejection`. Also covers the hybrid punishment: a
 * timeout when Discord allows one, a message ban otherwise.
 */
/* eslint-disable import-x/first */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Collection, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import {
  defaultGuildSettings,
  FEATURES,
  type GuildSettings,
  type OperatorCapabilities,
} from '../../../../src/core/guild-settings';

const scheduledCallbacks: Array<() => void> = [];
vi.mock('node-schedule', () => ({
  default: {
    scheduleJob: (_when: unknown, cb: () => void) => {
      scheduledCallbacks.push(cb);
      return { cancel: vi.fn() };
    },
  },
}));

import BanUser from '../../../../src/handlers/commands/ban_user';
import { echoTranslator } from '../../../fixtures/runtime';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { batchAwareMemberFetch, buildGuildMember } from '../../../fixtures/discord/member-builder';
import { FakeModerationVoteRepo } from '../../../fixtures/moderation-vote-repo';
import { err } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import type { BallotChoice } from '../../../../src/persistence/repositories/moderation-vote.repo';
import { v2Buttons, v2Text } from '../../../fixtures/v2-card';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';
import { MemberPunishments } from '../../../../src/application/moderation-vote/member-punishments';

const GUILD_ID = 'g1';
const TARGET_ID = 'u-target';

interface Fixture {
  /** Reaction count reported on the judgement message (excludes the bot's own). */
  readonly votes: number;
  /** Whether `member.timeout` resolves. */
  readonly timeoutSucceeds: boolean;
  readonly targetIsBot?: boolean;
  /** The guild's configured voter role; `null` leaves it unset. */
  readonly voterRoleId?: string | null;
  readonly settings?: GuildSettings;
  readonly moderatable?: boolean;
  /** Whether the bot holds Manage Messages at guild level, for message bans. */
  readonly manageMessages?: boolean;
  /** Whether the target is one of the bot's configured admins. */
  readonly targetIsAdmin?: boolean;
  /** The bot's permissions in the invoking channel; defaults to read access. */
  readonly appPermissions?: readonly bigint[];
}

const build = (fixture: Fixture) => {
  const reply = vi.fn(async () => undefined);
  const judgeMessage = {
    reactions: {
      resolve: () => ({
        count: fixture.votes + 1,
        users: {
          fetch: vi.fn(
            async () => new Collection([['eligible-voter', { id: 'eligible-voter', bot: false }]]),
          ),
        },
      }),
    },
    reply,
    edit: vi.fn(async (_view: unknown) => undefined),
    delete: vi.fn(async () => undefined),
    react: vi.fn(async () => undefined),
    id: 'judge-1',
    guildId: GUILD_ID,
  };
  const member = buildGuildMember({
    id: TARGET_ID,
    displayName: 'Target',
    bot: fixture.targetIsBot ?? false,
  });
  const timeout = vi.fn(async () => {
    if (!fixture.timeoutSucceeds) throw new Error('Missing Permissions');
  });
  Object.assign(member, { timeout, moderatable: fixture.moderatable ?? true });
  Object.assign(member.user, { tag: 'target#1' });
  const send = vi.fn(async (_options: unknown) => judgeMessage);
  const channel = {
    id: 'c1',
    isSendable: () => true,
    send,
    messages: { fetch: vi.fn(async () => judgeMessage) },
  };
  const guild = buildGuild({ id: GUILD_ID, members: [member] });
  Object.assign(guild.members, {
    me: {
      id: 'bot-1',
      permissions: new PermissionsBitField(
        fixture.manageMessages ? [PermissionFlagsBits.ManageMessages] : [],
      ),
    },
  });
  const punishments = new MemberPunishments();
  const repo = new FakeModerationVoteRepo();
  const repos = { moderationVote: repo };
  const { bot, logger } = buildFakeBot({
    clientId: 'bot-1',
    isAdmin: (userId: string) => fixture.targetIsAdmin === true && userId === TARGET_ID,
    memberPunishments: punishments,
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    getRepos: () => repos,
    guildRegistry: { getRepos: () => repos, listGuildIds: () => [GUILD_ID] },
    client: {
      guilds: { cache: new Map([[GUILD_ID, guild]]) },
      channels: { cache: new Map([['c1', channel]]) },
    },
    ...(fixture.settings
      ? {
          guildSettings: {
            get: () => ({ settings: fixture.settings }),
            isEnabled: vi.fn(() => true),
          },
        }
      : {}),
    getGuildInfo: () =>
      fixture.voterRoleId === null
        ? { roles: {} }
        : { roles: { ban_user: { id: fixture.voterRoleId ?? 'role-1' } } },
  });

  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    userId: 'u-init',
    username: 'initiator',
    member: buildGuildMember({ id: 'u-init', displayName: 'Initiator' }),
    guild,
    channel,
    options: { user: TARGET_ID },
    sink,
  });
  Object.assign(interaction, {
    appPermissions: new PermissionsBitField(
      fixture.appPermissions ?? [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    ),
  });
  if (fixture.settings) {
    interaction.guild!.members.fetch = vi
      .fn()
      .mockImplementation(
        batchAwareMemberFetch(async (user: string) =>
          user === TARGET_ID ? member : buildGuildMember({ id: user, roleIds: ['voter-role'] }),
        ),
      );
  }
  return {
    bot,
    interaction,
    sink,
    member,
    timeout,
    reply,
    send,
    error: logger.error,
    judgeMessage,
    repo,
    channel,
    punishments,
  };
};

afterEach(() => {
  scheduledCallbacks.length = 0;
  vi.clearAllMocks();
});

describe('ban_user judgement', () => {
  it('times the target out when the vote threshold is met', async () => {
    const { bot, interaction, timeout, reply, sink } = build({
      votes: 5,
      timeoutSucceeds: true,
    });

    await new BanUser().execute(interaction, bot);
    expect(scheduledCallbacks).toHaveLength(1);
    // The invoking acknowledgement is replaced by the public vote message.
    expect(sink.defers).toEqual([{}]);
    expect(sink.deletes).toEqual(['@original']);
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith('replies:ban_user.timed_out'));
    expect(timeout).toHaveBeenCalledTimes(1);
  });

  it('logs the reason when the timeout is refused, then bans their messages', async () => {
    const { bot, interaction, reply, error, punishments } = build({
      votes: 5,
      timeoutSucceeds: false,
      manageMessages: true,
    });

    await new BanUser().execute(interaction, bot);
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith('replies:ban_user.cannot_timeout'));

    // A bare `catch {}` used to hide whether this was a missing
    // permission or a role-hierarchy problem.
    expect(error).toHaveBeenCalled();
    expect(punishments.messagesBlocked(GUILD_ID, TARGET_ID)).toBe(true);
  });

  it('applies nothing when the timeout is refused and messages cannot be deleted', async () => {
    const { bot, interaction, reply, punishments } = build({ votes: 5, timeoutSucceeds: false });

    await new BanUser().execute(interaction, bot);
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith('replies:ban_user.timeout_refused'));
    expect(punishments.isEmpty()).toBe(true);
  });

  it('reports a vote that fell short without timing anyone out', async () => {
    const { bot, interaction, timeout, reply } = build({ votes: 1, timeoutSucceeds: true });

    await new BanUser().execute(interaction, bot);
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith('replies:ban_user.vote_failed'));

    expect(timeout).not.toHaveBeenCalled();
  });

  it('routes a rejected judgement to the logger rather than an unhandled rejection', async () => {
    const { bot, interaction, error } = build({ votes: 5, timeoutSucceeds: true });
    await new BanUser().execute(interaction, bot);

    // node-schedule discards the value its callback returns, so without
    // the wrapper the rejection had no path back to this vote.
    bot.translator = {
      ...echoTranslator(),
      t: () => {
        throw new Error('catalog exploded');
      },
    };
    expect(() => scheduledCallbacks[0]?.()).not.toThrow();
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
  });
});

describe('ban_user vote call', () => {
  it('refuses a bot target before any vote is posted', async () => {
    const { bot, interaction, send, sink } = build({
      votes: 5,
      timeoutSucceeds: true,
      targetIsBot: true,
    });

    await new BanUser().execute(interaction, bot);

    expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.cannot_ban_bot' }]);
    expect(sink.deletes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(scheduledCallbacks).toHaveLength(0);
  });

  it('pings only the configured voter role', async () => {
    const { bot, interaction, send } = build({ votes: 0, timeoutSucceeds: true });

    await new BanUser().execute(interaction, bot);

    expect(send).toHaveBeenCalledWith({
      content: 'replies:ban_user.vote_call\nreplies:ban_user.vote_ping',
      allowedMentions: { roles: ['role-1'] },
    });
  });

  it('pings nobody when no voter role is configured', async () => {
    const { bot, interaction, send } = build({
      votes: 0,
      timeoutSucceeds: true,
      voterRoleId: null,
    });

    await new BanUser().execute(interaction, bot);

    expect(send).toHaveBeenCalledWith({
      content: 'replies:ban_user.vote_call',
      allowedMentions: { parse: [] },
    });
  });
});

const guildSettings = (): GuildSettings => {
  const capabilities: OperatorCapabilities = {
    features: Object.fromEntries(
      FEATURES.map((name) => [name, true]),
    ) as OperatorCapabilities['features'],
    socialProviders: [],
    maxRandomProbability: 1,
    minCooldownSeconds: 0,
    maxPreviewUrls: 5,
  };
  const settings = defaultGuildSettings(capabilities);
  settings.moderationVote = {
    thresholdMode: 'fixed',
    threshold: 2,
    activeRatioPercent: 30,
    voteWindowSeconds: 120,
    durationMinutes: 3,
    voterRoleIds: ['voter-role'],
  };
  return settings;
};
type Built = ReturnType<typeof build>;

/** Record ballots on the stored vote, as the card's buttons would. */
const castBallots = (repo: Built['repo'], ballots: Record<string, BallotChoice>): void => {
  const [stored] = [...repo.votes.values()];
  repo.seed({ ...stored!, ballots: { ...stored!.ballots, ...ballots } });
};

/** The text of the card the judgement edited, which must be a V2 edit. */
const judgedCard = (judgeMessage: Built['judgeMessage']): string => {
  const view = judgeMessage.edit.mock.calls.at(-1)?.[0] as Parameters<typeof v2Text>[0];
  expect(view).toMatchObject({ content: '', flags: MessageFlags.IsComponentsV2 });
  return v2Text(view);
};

describe('guild-configured moderation votes', () => {
  it('pings the voter roles from a line, then posts the button card without pings', async () => {
    const { bot, interaction, send, judgeMessage } = build({
      votes: 100,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    const translate = vi.fn((key: string) => key);
    bot.translator = { ...echoTranslator(), t: translate };
    await new BanUser().execute(interaction, bot);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toEqual({
      content: 'replies:ban_user.vote_line',
      allowedMentions: { parse: [], roles: ['voter-role'] },
    });
    const card = send.mock.calls[1]?.[0] as Parameters<typeof v2Text>[0];
    expect(card).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(v2Buttons(card).map((button) => button.custom_id.split('|')[1])).toEqual([
      'yes',
      'no',
      'cancel',
    ]);
    expect(translate).toHaveBeenCalledWith(
      'replies:ban_user.vote_line',
      expect.objectContaining({ roles: '<@&voter-role>', seconds: 120 }),
    );
    expect(translate).toHaveBeenCalledWith('replies:ban_user.rule', { threshold: 2 });
    expect(translate).toHaveBeenCalledWith('replies:ban_user.duration_minutes', { count: 3 });
    // Ballots are buttons now: no reaction is added, and 👍 is never counted.
    expect(judgeMessage.react).not.toHaveBeenCalled();
  });

  it('posts only the card when every member may vote', async () => {
    const settings = guildSettings();
    settings.moderationVote.voterRoleIds = [];
    const { bot, interaction, send } = build({ votes: 0, timeoutSucceeds: true, settings });
    await new BanUser().execute(interaction, bot);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ flags: MessageFlags.IsComponentsV2 });
  });

  it('ignores 👍 reactions and fails without ballots', async () => {
    const { bot, interaction, send, timeout, reply, judgeMessage, repo } = build({
      votes: 100,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    await new BanUser().execute(interaction, bot);
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(judgeMessage.edit).toHaveBeenCalled());
    expect(judgedCard(judgeMessage)).toContain('replies:ban_user.result_failed');
    expect(timeout).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect([...repo.votes.values()][0]?.status).toBe('failed'));
  });

  it('cancels outstanding votes when moderation is switched off', async () => {
    const { bot, interaction, timeout, judgeMessage, repo } = build({
      votes: 100,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    const enabled = vi.fn(() => true);
    Object.assign(bot.guildSettings!, { isEnabled: enabled });
    await new BanUser().execute(interaction, bot);
    castBallots(repo, { 'voter-a': 'yes', 'voter-b': 'yes' });
    enabled.mockReturnValue(false);
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(judgeMessage.edit).toHaveBeenCalled());
    expect(judgedCard(judgeMessage)).toContain('replies:ban_user.reason_disabled');
    expect(timeout).not.toHaveBeenCalled();
  });

  it('cancels a poll when the saved voter-role policy changes', async () => {
    const settings = guildSettings();
    const { bot, interaction, timeout, judgeMessage, repo } = build({
      votes: 100,
      timeoutSucceeds: true,
      settings,
    });
    await new BanUser().execute(interaction, bot);
    castBallots(repo, { 'voter-a': 'yes', 'voter-b': 'yes' });
    settings.moderationVote.voterRoleIds = ['replacement-role'];
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(judgeMessage.edit).toHaveBeenCalled());
    expect(judgedCard(judgeMessage)).toContain('replies:ban_user.reason_disabled');
    expect(timeout).not.toHaveBeenCalled();
  });

  it('refuses a target it can neither time out nor message-ban', async () => {
    const { bot, interaction, send, sink } = build({
      votes: 100,
      timeoutSucceeds: true,
      settings: guildSettings(),
      moderatable: false,
    });
    await new BanUser().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.target_ineligible' }]);
    expect(send).not.toHaveBeenCalled();
    expect(scheduledCallbacks).toHaveLength(0);
  });

  it.each([true, false])(
    'refuses a configured bot admin (moderatable: %s)',
    async (moderatable) => {
      const { bot, interaction, send, sink } = build({
        votes: 100,
        timeoutSucceeds: true,
        settings: guildSettings(),
        moderatable,
        manageMessages: true,
        targetIsAdmin: true,
      });
      await new BanUser().execute(interaction, bot);
      expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.cannot_ban_admin' }]);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['an untouchable member', { moderatable: false, timeoutSucceeds: true }],
    ['a member Discord refuses to time out', { moderatable: true, timeoutSucceeds: false }],
  ])('message-bans %s and stores the punishment on the vote', async (_label, fixture) => {
    const { bot, interaction, judgeMessage, repo, timeout, punishments } = build({
      votes: 100,
      settings: guildSettings(),
      manageMessages: true,
      ...fixture,
    });
    await new BanUser().execute(interaction, bot);
    castBallots(repo, { 'voter-a': 'yes', 'voter-b': 'yes' });
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(judgeMessage.edit).toHaveBeenCalled());
    expect(timeout).toHaveBeenCalledTimes(fixture.moderatable ? 1 : 0);
    const card = judgedCard(judgeMessage);
    expect(card).toContain('replies:ban_user.result_passed_message_ban');
    expect(card).not.toContain('reason_timeout_refused');
    expect(punishments.messagesBlocked(GUILD_ID, TARGET_ID)).toBe(true);
    const [stored] = [...repo.votes.values()];
    expect(stored?.punishment).toEqual({ mode: 'message_ban', until: expect.any(Number) });
  });

  it('reports no punishment when Discord refuses and messages cannot be deleted', async () => {
    const { bot, interaction, judgeMessage, repo, punishments } = build({
      votes: 100,
      timeoutSucceeds: false,
      settings: guildSettings(),
    });
    await new BanUser().execute(interaction, bot);
    castBallots(repo, { 'voter-a': 'yes', 'voter-b': 'yes' });
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(judgeMessage.edit).toHaveBeenCalled());
    expect(judgedCard(judgeMessage)).toContain('replies:ban_user.reason_timeout_refused');
    expect(punishments.isEmpty()).toBe(true);
  });

  it('applies the configured default duration after enough eligible yes ballots', async () => {
    const { bot, interaction, timeout, repo } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    await new BanUser().execute(interaction, bot);
    castBallots(repo, { 'voter-a': 'yes', 'voter-b': 'yes', 'voter-c': 'no' });
    scheduledCallbacks[0]?.();
    await vi.waitFor(() =>
      expect(timeout).toHaveBeenCalledWith(180000, 'replies:ban_user.timeout_reason'),
    );
  });

  it('takes the ping line back when the card cannot be posted', async () => {
    const { bot, interaction, repo, send, judgeMessage } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    send.mockResolvedValueOnce(judgeMessage).mockRejectedValueOnce(new Error('Invalid Form Body'));
    await new BanUser().execute(interaction, bot);
    expect(judgeMessage.delete).toHaveBeenCalledTimes(1);
    expect([...repo.votes.values()][0]?.status).toBe('cancelled');
    expect(scheduledCallbacks).toHaveLength(0);
  });
});

describe('persisted and dynamic /ban_user votes', () => {
  const recentMessages = (authors: readonly string[]) =>
    new Collection(
      authors.map((author, index) => [
        String(900000000000000000n + BigInt(index)),
        {
          id: String(900000000000000000n + BigInt(index)),
          author: { id: author, bot: false },
          webhookId: null,
          system: false,
          createdTimestamp: Date.now(),
        },
      ]),
    );

  it('persists the vote, binds its message and closes it after judgement', async () => {
    const { bot, interaction, repo, judgeMessage } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    await new BanUser().execute(interaction, bot);
    const [stored] = [...repo.votes.values()];
    expect(stored).toMatchObject({
      kind: 'timeout',
      ballotMode: 'button',
      ballots: {},
      channelId: 'c1',
      messageId: 'judge-1',
      targetId: TARGET_ID,
      initiatorId: 'u-init',
      threshold: { mode: 'fixed', required: 2 },
      voterRoleIds: ['voter-role'],
      durationMinutes: 3,
      status: 'open',
    });
    scheduledCallbacks[0]?.();
    await vi.waitFor(() => expect(judgeMessage.edit).toHaveBeenCalled());
    await vi.waitFor(() => expect(repo.votes.get(stored!.id)?.status).toBe('failed'));
  });

  it('derives a dynamic threshold from the last day of channel activity', async () => {
    const settings = guildSettings();
    settings.moderationVote.thresholdMode = 'dynamic';
    settings.moderationVote.activeRatioPercent = 50;
    const { bot, interaction, repo, channel, send } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings,
    });
    channel.messages.fetch = vi.fn(async () =>
      recentMessages(['a', 'b', 'c', 'd', 'e', 'f', 'g', TARGET_ID]),
    ) as never;
    const translate = vi.fn((key: string) => key);
    bot.translator = { ...echoTranslator(), t: translate };
    await new BanUser().execute(interaction, bot);
    expect([...repo.votes.values()][0]?.threshold).toEqual({
      mode: 'dynamic',
      required: 4,
      active: 7,
      activeCapped: false,
      ratioPercent: 50,
    });
    expect(translate).toHaveBeenCalledWith('replies:ban_user.threshold_dynamic', {
      active: 7,
      ratio: 50,
      threshold: 4,
    });
    expect(v2Text(send.mock.calls.at(-1)?.[0] as Parameters<typeof v2Text>[0])).toContain(
      'replies:ban_user.threshold_dynamic',
    );
  });

  it('refuses to start when channel activity cannot be read', async () => {
    const settings = guildSettings();
    settings.moderationVote.thresholdMode = 'dynamic';
    const { bot, interaction, repo, channel, send, sink } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings,
    });
    channel.messages.fetch = vi.fn(async () => {
      throw new Error('Missing Access');
    }) as never;
    await new BanUser().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.activity_unavailable' }]);
    expect(send).not.toHaveBeenCalled();
    expect(repo.votes.size).toBe(0);
  });

  it('refuses a dynamic threshold when the bot cannot read message history', async () => {
    const settings = guildSettings();
    settings.moderationVote.thresholdMode = 'dynamic';
    const { bot, interaction, repo, channel, send, sink } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings,
      appPermissions: [PermissionFlagsBits.ViewChannel],
    });
    // Discord answers an empty page here, which must not become a 2-vote floor.
    const fetch = vi.fn(async () => recentMessages([]));
    channel.messages.fetch = fetch as never;
    await new BanUser().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.activity_unavailable' }]);
    expect(fetch).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(repo.votes.size).toBe(0);
  });

  it('refuses to start without a guild database', async () => {
    const { bot, interaction, send, sink } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    Object.assign(bot, { getRepos: () => undefined });
    await new BanUser().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.unavailable' }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('cancels the record when the vote message cannot be posted', async () => {
    const { bot, interaction, repo, send } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    send.mockRejectedValueOnce(new Error('Missing Permissions'));
    await new BanUser().execute(interaction, bot);
    expect([...repo.votes.values()][0]?.status).toBe('cancelled');
    expect(scheduledCallbacks).toHaveLength(0);
  });
});

describe('governed /ban_user edge paths', () => {
  it('reports when the invoking channel cannot receive the vote', async () => {
    const { bot, interaction, sink, send } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    Object.assign(interaction, { channel: { id: 'c1', isSendable: () => false } });
    await new BanUser().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'replies:ban_user.unavailable' }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('still schedules the vote when binding its message fails', async () => {
    const { bot, interaction, repo, error } = build({
      votes: 0,
      timeoutSucceeds: true,
      settings: guildSettings(),
    });
    vi.spyOn(repo, 'bindMessage').mockResolvedValue(
      err(databaseErrorFrom(new Error('down'), { operation: 'test' })),
    );
    await new BanUser().execute(interaction, bot);
    expect(error).toHaveBeenCalled();
    expect(scheduledCallbacks).toHaveLength(1);
  });

  it('shows a capped dynamic threshold as a lower bound', async () => {
    const settings = guildSettings();
    settings.moderationVote.thresholdMode = 'dynamic';
    const { bot, interaction, channel } = build({ votes: 0, timeoutSucceeds: true, settings });
    let next = 10_000;
    channel.messages.fetch = vi.fn(
      async () =>
        new Collection(
          Array.from({ length: 100 }, () => {
            next -= 1;
            const id = String(900000000000000000n + BigInt(next));
            return [
              id,
              {
                id,
                author: { id: `u${next % 40}`, bot: false },
                webhookId: null,
                system: false,
                createdTimestamp: Date.now(),
              },
            ];
          }),
        ),
    ) as never;
    const translate = vi.fn((key: string) => key);
    bot.translator = { ...echoTranslator(), t: translate };
    await new BanUser().execute(interaction, bot);
    expect(translate).toHaveBeenCalledWith(
      'replies:ban_user.threshold_dynamic_capped',
      expect.objectContaining({ active: 40, threshold: 12 }),
    );
  });
});
