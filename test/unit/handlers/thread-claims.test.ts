import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelType,
  Collection,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import ClaimCommand from '../../../src/handlers/commands/thread_claim/action';
import ClaimButton from '../../../src/handlers/buttons/thread_claim';
import { buildThreadClaimCard } from '../../../src/handlers/thread-claim-view';
import { MAX_CLAIM_RECIPIENTS } from '../../../src/handlers/thread-claim-reviewers';
import { V2_MAX_TEXT_LENGTH, v2Message } from '../../../src/infra/discord/v2';
import { v2Accent, v2Buttons, v2Text } from '../../fixtures/v2-card';
import type { ThreadClaim } from '../../../src/persistence/repositories/thread-moderation.repo';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';

/** Failed delivery leaves each sent card showing the failure, with both buttons disabled. */
const expectDeliveryFailedCard = (edit: ReturnType<typeof vi.fn>): void => {
  const card = edit.mock.calls.at(-1)?.[0] as Parameters<typeof v2Text>[0];
  expect(card).toMatchObject({ content: '', flags: MessageFlags.IsComponentsV2 });
  expect(v2Text(card)).toContain('replies:thread_moderation.claim_status_delivery_failed');
  expect(v2Buttons(card).every((button) => button.disabled)).toBe(true);
};

const BOT = '100000000000000001';
const GUILD = '100000000000000002';
const THREAD = '100000000000000003';
const OWNER = '100000000000000004';
const APPLICANT = '100000000000000005';
const ADMIN = '100000000000000006';
const OTHER_ADMIN = '100000000000000007';
const GUILD_OWNER = '100000000000000008';
const MANAGER = '100000000000000014';
const OTHER_MANAGER = '100000000000000015';
const MODERATOR = '100000000000000016';
const BOT_MANAGER = '100000000000000017';
const CLAIM = '0123456789abcdef01234567';

interface FakeMember {
  readonly id: string;
  readonly user: { readonly id: string; readonly bot: boolean };
  readonly roles: { readonly cache: ReadonlySet<string> };
  readonly permissions: PermissionsBitField;
}
const member = (
  id: string,
  roles: readonly string[] = [],
  bot = false,
  permissions: bigint = 0n,
): FakeMember => ({
  id,
  user: { id, bot },
  roles: { cache: new Set(roles) },
  permissions: new PermissionsBitField(permissions),
});
/**
 * The default server: the owner, two members with Manage Server or
 * Administrator, a moderator without either, a bot with Manage Server and
 * the bot admins, who hold no server permission.
 */
const SERVER_MEMBERS: readonly FakeMember[] = [
  member(APPLICANT),
  member(OWNER),
  member(GUILD_OWNER),
  member(OTHER_MANAGER, [], false, PermissionFlagsBits.Administrator),
  member(MANAGER, [], false, PermissionFlagsBits.ManageGuild),
  member(MODERATOR, [], false, PermissionFlagsBits.ManageMessages),
  member(BOT_MANAGER, [], true, PermissionFlagsBits.ManageGuild),
  member(ADMIN),
  member(OTHER_ADMIN),
];
const NOW = Date.UTC(2026, 0, 15, 12);

// Only Date is faked: expiry checks and recorded timestamps read one
// fixed instant, while discord.js fakes keep their real timers.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

const build = () => {
  const claim: { -readonly [Key in keyof ThreadClaim]: ThreadClaim[Key] } = {
    id: CLAIM,
    applicant_id: APPLICANT,
    owner_id: OWNER,
    reason: 'Lost access to my original account',
    requested_at: NOW,
    expires_at: NOW + 86400_000,
    status: 'pending',
    delivery_completed_at: NOW,
    review_scope: 'server',
    notices: [{ admin_id: MANAGER, channel_id: 'dm', message_id: 'message' }],
  };
  const repo = {
    isManager: vi.fn().mockResolvedValue({ ok: true, value: false }),
    createClaim: vi.fn().mockResolvedValue({ ok: true, value: 'created' }),
    bindClaimNotices: vi.fn().mockResolvedValue({ ok: true, value: true }),
    completeClaimDelivery: vi.fn().mockResolvedValue({ ok: true, value: true }),
    failClaimDelivery: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
    findClaim: vi.fn().mockImplementation(async () => ({ ok: true, value: claim })),
    decideClaim: vi.fn().mockImplementation(async (...args: unknown[]) => {
      claim.status = args[6] ? 'approved' : 'rejected';
      return { ok: true, value: true };
    }),
  };
  const fetchMember = vi.fn();
  const has = vi.fn().mockReturnValue(true);
  const membership = vi.fn().mockResolvedValue({ id: APPLICANT });
  const fetchChannel = vi.fn();
  const threadSend = vi.fn().mockResolvedValue(undefined);
  const guild = buildGuild({ id: GUILD, ownerId: GUILD_OWNER });
  Object.assign(guild.members, { fetch: fetchMember });
  Object.assign(guild.channels, { fetch: fetchChannel });
  const thread = {
    id: THREAD,
    guildId: GUILD,
    guild,
    ownerId: OWNER as string | null,
    type: ChannelType.PublicThread,
    isThread: () => true,
    permissionsFor: () => ({ has }),
    members: { fetch: membership },
    send: threadSend,
  };
  fetchChannel.mockResolvedValue(thread);
  const message = { id: 'message', channelId: 'dm', edit: vi.fn().mockResolvedValue(undefined) };
  const send = vi.fn().mockResolvedValue(message);
  const createDM = vi
    .fn()
    .mockResolvedValue({ id: 'dm', messages: { fetch: vi.fn().mockResolvedValue(message) } });
  const fetchUser = vi.fn().mockResolvedValue({ send, createDM });
  const fetchGuild = vi.fn().mockResolvedValue(guild);
  const getRepos = vi
    .fn()
    .mockImplementation((id: string) => (id === GUILD ? { threadModeration: repo } : undefined));
  const { bot, logger } = buildFakeBot({
    clientId: BOT,
    threadModerationEnabled: true,
    adminIds: [ADMIN, OTHER_ADMIN],
    isAdmin: (id: string) => [ADMIN, OTHER_ADMIN].includes(id),
    getRepos,
    client: { users: { fetch: fetchUser }, guilds: { fetch: fetchGuild } },
  });
  const commandSink = newInteractionSink();
  const command = buildChatInputInteraction({
    userId: APPLICANT,
    guild,
    channels: { thread: { id: THREAD } },
    options: { reason: claim.reason },
    sink: commandSink,
  });
  const buttonSink = newInteractionSink();
  const button = buildButtonInteraction({
    customId: `thread_claim|approve|${GUILD}|${THREAD}|${CLAIM}`,
    userId: MANAGER,
    guildId: null,
    sink: buttonSink,
  });
  // The button builder has no `deferReply`, channel or message surface;
  // the handler binds the review to the DM message it was sent on.
  Object.assign(button, {
    channelId: 'dm',
    message: { id: 'message', author: { id: BOT } },
    deferReply: async (opts?: { flags?: number }) => {
      buttonSink.defers.push(opts ?? {});
      buttonSink.acknowledged.deferred = true;
    },
  });
  const fixture = {
    bot,
    logger,
    repo,
    claim,
    command,
    commandSink,
    button,
    buttonSink,
    thread,
    fetchChannel,
    has,
    fetchMember,
    membership,
    fetchUser,
    fetchGuild,
    send,
    threadSend,
    message,
    createDM,
    getRepos,
    execute: () => new ClaimCommand().execute(command, bot),
    review: () => new ClaimButton().execute(button, bot),
  };
  withMembers(fixture, SERVER_MEMBERS);
  return fixture;
};

/** The guild's member list is exactly `members`; anyone else is an Unknown Member. */
function withMembers(
  f: { readonly fetchMember: ReturnType<typeof vi.fn> },
  members: readonly FakeMember[],
): void {
  const byId = new Map(members.map((entry) => [entry.id, entry]));
  f.fetchMember.mockImplementation(async (query?: { user: string }) => {
    if (!query) return new Collection(members.map((entry) => [entry.id, entry]));
    const found = byId.get(query.user);
    if (!found) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
    return found;
  });
}

const expectReply = (sink: ReturnType<typeof newInteractionSink>, key: string) => {
  expect(sink.editReplies.at(-1)).toEqual({
    content: `replies:thread_moderation.${key}`,
    allowedMentions: { parse: [] },
  });
};

describe('thread claim card status', () => {
  it.each([
    ['pending', 86400_000, true, 'pending', 0xfee75c, false],
    ['pending', 86400_000, false, 'pending', 0xfee75c, true],
    ['pending', -1000, true, 'expired', 0x99aab5, true],
    ['approved', 86400_000, true, 'approved', 0x57f287, true],
    ['approved', -1000, true, 'approved', 0x57f287, true],
    ['rejected', 86400_000, true, 'rejected', 0x99aab5, true],
    ['delivery_failed', 86400_000, true, 'delivery_failed', 0xed4245, true],
  ] as const)(
    'renders %s with expiry offset %i and enabled=%s',
    (status, expiryOffset, enabled, displayedStatus, color, disabled) => {
      const f = build();
      const card = v2Message([
        buildThreadClaimCard(
          f.bot,
          GUILD,
          THREAD,
          { ...f.claim, status, expires_at: NOW + expiryOffset },
          enabled,
        ),
      ]);
      expect(v2Accent(card)).toBe(color);
      expect(v2Text(card)).toContain(
        `**replies:thread_moderation.claim_status** replies:thread_moderation.claim_status_${displayedStatus}`,
      );
      // Approve and Reject sit inside the one container.
      expect(card.components).toHaveLength(1);
      expect(v2Buttons(card).map((button) => button.disabled)).toEqual([disabled, disabled]);
    },
  );
});

describe('thread_claim submission', () => {
  it('renders a maximum-length Markdown reason without exceeding embed limits', async () => {
    const f = build();
    const reason = '*'.repeat(1000);
    Object.assign(f.command.options, { getString: () => reason });
    const card = v2Message([
      buildThreadClaimCard(f.bot, GUILD, THREAD, { ...f.claim, reason }, false),
    ]);
    expect(() => card.components[0]!.toJSON()).not.toThrow();
    const text = v2Text(card);
    expect(text.replaceAll('\\', '')).toContain(reason);
    expect(text.length).toBeGreaterThan(1024);
    expect(text.length).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    await f.execute();
    expectReply(f.commandSink, 'claim_submitted');
  });

  it('sends disabled cards to the server managers by default, persists bindings, then enables them', async () => {
    const f = build();
    f.send.mockImplementation(async (card) => {
      expect(card).toMatchObject({
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
      expect(card).not.toHaveProperty('content');
      expect(v2Buttons(card).every((button) => button.disabled)).toBe(true);
      expect(f.repo.bindClaimNotices).not.toHaveBeenCalled();
      return f.message;
    });
    f.message.edit.mockImplementation(async (card) => {
      expect(f.repo.bindClaimNotices).toHaveBeenCalledOnce();
      expect(f.repo.completeClaimDelivery).not.toHaveBeenCalled();
      expect(card).toMatchObject({ content: '', flags: MessageFlags.IsComponentsV2 });
      expect(v2Buttons(card).every((button) => !button.disabled)).toBe(true);
    });
    f.repo.completeClaimDelivery.mockImplementation(async () => {
      expect(f.message.edit).toHaveBeenCalledTimes(3);
      expect(f.commandSink.editReplies).toEqual([]);
      return { ok: true, value: true };
    });
    await f.execute();
    expect(f.repo.completeClaimDelivery).toHaveBeenCalledWith(BOT, THREAD, expect.any(String), NOW);
    // The owner first, then Manage Server holders by ID; bots, moderators and
    // bot admins without server permissions receive nothing.
    expect(f.fetchUser.mock.calls.map(([id]) => id)).toEqual([GUILD_OWNER, MANAGER, OTHER_MANAGER]);
    expect(f.repo.createClaim).toHaveBeenCalledWith(
      BOT,
      THREAD,
      expect.objectContaining({
        applicant_id: APPLICANT,
        owner_id: OWNER,
        status: 'pending',
        requested_at: NOW,
        expires_at: NOW + 7 * 86400_000,
        review_scope: 'server',
      }),
    );
    expect(f.repo.bindClaimNotices).toHaveBeenCalledWith(BOT, THREAD, expect.any(String), [
      expect.objectContaining({ admin_id: GUILD_OWNER }),
      expect.objectContaining({ admin_id: MANAGER }),
      expect.objectContaining({ admin_id: OTHER_MANAGER }),
    ]);
    expectReply(f.commandSink, 'claim_submitted');
  });

  it('succeeds if at least one admin can receive and enable a card', async () => {
    const f = build();
    f.fetchUser.mockRejectedValueOnce(new Error('DM closed'));
    await f.execute();
    expectReply(f.commandSink, 'claim_submitted');
    expect(f.repo.failClaimDelivery).not.toHaveBeenCalled();
  });

  it.each(['closed', 'bind', 'enable'])(
    'fails safely when delivery stage %s fails',
    async (stage) => {
      const f = build();
      if (stage === 'closed') f.send.mockRejectedValue(new Error('DM closed'));
      if (stage === 'bind') f.repo.bindClaimNotices.mockResolvedValue({ ok: true, value: false });
      if (stage === 'enable') f.message.edit.mockRejectedValue(new Error('Cannot edit'));
      await f.execute();
      expectReply(f.commandSink, 'claim_delivery_failed');
      expect(f.repo.failClaimDelivery).toHaveBeenCalledWith(BOT, THREAD, expect.any(String));
      if (stage !== 'closed') expectDeliveryFailedCard(f.message.edit);
    },
  );

  it.each(['duplicate', 'cooldown'])('does not resend a %s request', async (status) => {
    const f = build();
    f.repo.createClaim.mockResolvedValue({ ok: true, value: status });
    await f.execute();
    expectReply(f.commandSink, `claim_${status}`);
    expect(f.send).not.toHaveBeenCalled();
  });

  it.each(['expired', 'error'])(
    'does not report success when delivery completion fails: %s',
    async (scenario) => {
      const f = build();
      if (scenario === 'expired')
        f.repo.completeClaimDelivery.mockResolvedValue({ ok: true, value: false });
      else
        f.repo.completeClaimDelivery.mockResolvedValue({
          ok: false,
          error: new Error('Completion write failed'),
        });
      await f.execute();
      expect(f.repo.completeClaimDelivery).toHaveBeenCalledOnce();
      expect(f.repo.failClaimDelivery).toHaveBeenCalledWith(BOT, THREAD, expect.any(String));
      expectDeliveryFailedCard(f.message.edit);
      expect(f.commandSink.editReplies.at(-1)).toEqual(
        expect.objectContaining({
          content: `replies:thread_moderation.${scenario === 'expired' ? 'claim_delivery_failed' : 'claim_failed'}`,
        }),
      );
    },
  );

  it.each([
    'dm',
    'foreign',
    'nonthread',
    'owner',
    'manager',
    'no-access',
    'private',
    'bot',
    'reason',
    'missing-owner',
    'no-reviewers',
  ])('rejects invalid applicant or context: %s', async (scenario) => {
    const f = build();
    const keys: Record<string, string> = {
      dm: 'thread_only',
      foreign: 'thread_only',
      nonthread: 'thread_only',
      owner: 'manager_already',
      manager: 'manager_already',
      'no-access': 'claim_no_access',
      private: 'claim_no_access',
      bot: 'protected_user',
      reason: 'claim_reason_invalid',
      'missing-owner': 'claim_owner_missing',
      'no-reviewers': 'claim_no_reviewers',
    };
    if (scenario === 'dm') Object.assign(f.command, { guild: null });
    if (scenario === 'foreign') f.thread.guildId = 'foreign';
    if (scenario === 'nonthread') f.thread.isThread = () => false;
    if (scenario === 'owner') Object.assign(f.command.user, { id: OWNER });
    if (scenario === 'manager') f.repo.isManager.mockResolvedValue({ ok: true, value: true });
    if (scenario === 'no-access') f.has.mockReturnValue(false);
    if (scenario === 'private') {
      f.thread.type = ChannelType.PrivateThread;
      f.has.mockImplementation((permission) => permission === PermissionFlagsBits.ViewChannel);
      f.membership.mockResolvedValue({ id: 'another-member' });
    }
    if (scenario === 'bot') f.fetchMember.mockResolvedValue({ user: { bot: true } });
    if (scenario === 'reason') Object.assign(f.command.options, { getString: () => ' ' });
    if (scenario === 'missing-owner') f.thread.ownerId = null;
    if (scenario === 'no-reviewers') {
      // The applicant owns the server and nobody else may manage it; bot
      // admins are not a fallback.
      Object.assign(f.thread.guild, { ownerId: APPLICANT });
      withMembers(f, [
        member(APPLICANT),
        member(MODERATOR, [], false, PermissionFlagsBits.ManageMessages),
        member(BOT_MANAGER, [], true, PermissionFlagsBits.ManageGuild),
        member(ADMIN),
      ]);
    }
    await f.execute();
    expectReply(f.commandSink, keys[scenario]!);
    expect(f.repo.createClaim).not.toHaveBeenCalled();
  });

  it('requires current guild membership and does not create a request on lookup failure', async () => {
    const f = build();
    f.fetchMember.mockRejectedValue(new Error('Unknown member'));
    await f.execute();
    expect(f.fetchMember).toHaveBeenCalledWith({ user: APPLICANT, force: true });
    expect(f.repo.createClaim).not.toHaveBeenCalled();
    expect(f.commandSink.editReplies.at(-1)).toEqual({
      content: 'replies:thread_moderation.claim_failed',
    });
  });
});

describe('thread_claim DM review', () => {
  it('blocks a pending approval when thread management is disabled', async () => {
    const f = build();
    Object.assign(f.bot, { guildSettings: settingsRuntime(NO_REVIEWERS, false) });
    await new ClaimButton().execute(f.button, f.bot);
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
    expect(f.claim.status).toBe('pending');
    expect(f.buttonSink.editReplies[0]?.content).toContain('replies:settings.feature_disabled');
  });

  it('keeps rejection available when thread management is disabled', async () => {
    const f = build();
    Object.assign(f.bot, { guildSettings: settingsRuntime(NO_REVIEWERS, false) });
    Object.assign(f.button, { customId: f.button.customId.replace('approve', 'reject') });
    await new ClaimButton().execute(f.button, f.bot);
    expect(f.claim.status).toBe('rejected');
    expect(f.repo.decideClaim).toHaveBeenCalledOnce();
  });
  it('does not decide a bound request before delivery has durably completed', async () => {
    const f = build();
    delete f.claim.delivery_completed_at;
    await f.review();
    expectReply(f.buttonSink, 'claim_delivering');
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
    expect(f.fetchChannel).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it('reports committed approval without another database read even if notification fails', async () => {
    const f = build();
    f.repo.findClaim
      .mockResolvedValueOnce({ ok: true, value: f.claim })
      .mockRejectedValue(new Error('Read unavailable after commit'));
    f.send.mockRejectedValue(new Error('Applicant DM closed'));
    await f.review();
    expect(f.repo.findClaim).toHaveBeenCalledOnce();
    expect(f.repo.decideClaim).toHaveBeenCalledOnce();
    expectReply(f.buttonSink, 'claim_approved');
    const card = f.message.edit.mock.calls[0]![0];
    // The edit converts a card delivered as an embed before the V2 layout.
    expect(card).toMatchObject({ content: '', embeds: [], flags: MessageFlags.IsComponentsV2 });
    const text = v2Text(card);
    expect(text).toContain(
      '**replies:thread_moderation.claim_status** replies:thread_moderation.claim_status_approved',
    );
    expect(text).toContain(`**replies:thread_moderation.claim_reviewer** <@${MANAGER}>`);
    expect(v2Buttons(card).every((button) => button.disabled)).toBe(true);
  });

  it('loads durable state in a new handler and atomically approves the exact bound request', async () => {
    const f = build();
    await f.review();
    expect(f.repo.findClaim).toHaveBeenCalledWith(BOT, THREAD, CLAIM);
    expect(f.fetchGuild).toHaveBeenCalledWith(GUILD);
    expect(f.fetchChannel).toHaveBeenCalledWith(THREAD, { force: true });
    expect(f.fetchMember).toHaveBeenCalledWith({ user: APPLICANT, force: true });
    expect(f.repo.decideClaim).toHaveBeenCalledWith(
      BOT,
      THREAD,
      CLAIM,
      MANAGER,
      'dm',
      'message',
      true,
      NOW,
    );
    expectReply(f.buttonSink, 'claim_approved');
    expect(f.send).toHaveBeenCalledWith({
      content: `replies:thread_moderation.claim_applicant_approved\nhttps://discord.com/channels/${GUILD}/${THREAD}`,
      allowedMentions: { parse: [] },
    });
    expect(f.threadSend).not.toHaveBeenCalled();
    await f.review();
    expect(f.repo.decideClaim).toHaveBeenCalledOnce();
    expectReply(f.buttonSink, 'claim_already_reviewed');
  });

  it.each([
    'nonadmin',
    'guild',
    'bot',
    'message',
    'channel',
    'recipient',
    'malformed',
    'foreign-guild',
    'foreign-thread',
    'foreign-claim',
    'expired',
    'decided',
  ])('rejects unauthorized or stale review: %s', async (scenario) => {
    const f = build();
    const customId = f.button.customId;
    if (scenario === 'nonadmin') {
      // A card bound to someone who is no manager still decides nothing.
      f.claim.notices = [{ admin_id: MODERATOR, channel_id: 'dm', message_id: 'message' }];
      Object.assign(f.button.user, { id: MODERATOR });
    }
    if (scenario === 'guild') Object.assign(f.button, { guildId: GUILD });
    if (scenario === 'bot') Object.assign(f.button.message.author, { id: 'foreign-bot' });
    if (scenario === 'message') Object.assign(f.button.message, { id: 'copied-message' });
    if (scenario === 'channel') Object.assign(f.button, { channelId: 'foreign-dm' });
    if (scenario === 'recipient') Object.assign(f.button.user, { id: OTHER_MANAGER });
    if (scenario === 'malformed') Object.assign(f.button, { customId: `${customId}|extra` });
    if (scenario === 'foreign-guild') {
      Object.assign(f.button, { customId: customId.replace(GUILD, OWNER) });
    }
    if (scenario === 'foreign-thread' || scenario === 'foreign-claim') {
      f.repo.findClaim.mockImplementation(async (_bot, thread, claim) => ({
        ok: true,
        value: thread === THREAD && claim === CLAIM ? f.claim : undefined,
      }));
      Object.assign(f.button, {
        customId:
          scenario === 'foreign-thread'
            ? customId.replace(THREAD, OWNER)
            : customId.replace(CLAIM, 'abcdefabcdefabcdefabcdef'),
      });
    }
    if (scenario === 'expired') f.claim.expires_at = NOW - 1;
    if (scenario === 'decided') f.claim.status = 'rejected';
    await f.review();
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expectReply(
      f.buttonSink,
      scenario === 'nonadmin'
        ? 'claim_reviewer_only'
        : scenario === 'expired'
          ? 'claim_expired'
          : scenario === 'decided'
            ? 'claim_already_reviewed'
            : scenario === 'foreign-guild'
              ? 'unavailable'
              : 'claim_stale',
    );
  });

  // A lookup that throws (the applicant left the guild or the private
  // thread) is not a ThreadManagementError, so it surfaces as the generic
  // failure reply rather than a specific key.
  it.each([
    ['owner', 'claim_owner_changed'],
    ['access', 'claim_no_access'],
    ['membership', 'claim_failed'],
    ['private', 'claim_failed'],
  ] as const)('rechecks applicant eligibility before approval: %s', async (scenario, key) => {
    const f = build();
    if (scenario === 'owner') f.thread.ownerId = ADMIN;
    if (scenario === 'access') f.has.mockReturnValue(false);
    if (scenario === 'membership') f.fetchMember.mockRejectedValue(new Error('Left guild'));
    if (scenario === 'private') {
      f.thread.type = ChannelType.PrivateThread;
      f.has.mockImplementation((permission) => permission === PermissionFlagsBits.ViewChannel);
      f.membership.mockRejectedValue(new Error('Left private thread'));
    }
    await f.review();
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    if (key === 'claim_failed') {
      expect(f.buttonSink.editReplies.at(-1)).toEqual({
        content: 'replies:thread_moderation.claim_failed',
      });
    } else {
      expectReply(f.buttonSink, key);
    }
  });

  it('allows rejection even when the applicant has left the server', async () => {
    const f = build();
    Object.assign(f.button, { customId: f.button.customId.replace('approve', 'reject') });
    withMembers(
      f,
      SERVER_MEMBERS.filter((entry) => entry.id !== APPLICANT),
    );
    await f.review();
    expect(f.fetchChannel).not.toHaveBeenCalled();
    expect(f.repo.decideClaim).toHaveBeenCalledWith(
      BOT,
      THREAD,
      CLAIM,
      MANAGER,
      'dm',
      'message',
      false,
      NOW,
    );
    expectReply(f.buttonSink, 'claim_rejected');
    expect(f.send).toHaveBeenCalledWith({
      content: `replies:thread_moderation.claim_applicant_rejected\nhttps://discord.com/channels/${GUILD}/${THREAD}`,
      allowedMentions: { parse: [] },
    });
  });

  it('does not announce approval when another reviewer wins the storage race', async () => {
    const f = build();
    f.repo.decideClaim.mockResolvedValue({ ok: true, value: false });
    await f.review();
    expectReply(f.buttonSink, 'claim_already_reviewed');
    expect(f.send).not.toHaveBeenCalled();
    expect(f.message.edit).not.toHaveBeenCalled();
  });

  it('keeps approval successful when card refresh and applicant notification fail', async () => {
    const f = build();
    f.createDM.mockRejectedValue(new Error('Admin DM unavailable'));
    f.send.mockRejectedValue(new Error('Applicant DM unavailable'));
    await f.review();
    expect(f.claim.status).toBe('approved');
    expect(f.repo.decideClaim).toHaveBeenCalledOnce();
    expect(f.repo.failClaimDelivery).not.toHaveBeenCalled();
    expectReply(f.buttonSink, 'claim_approved');
    expect(f.logger.error).toHaveBeenCalledTimes(2);
  });

  it('mentions the applicant in the thread when the approval DM fails', async () => {
    const f = build();
    f.send.mockRejectedValue(new Error('Applicant DM closed'));
    await f.review();
    expectReply(f.buttonSink, 'claim_approved');
    expect(f.threadSend).toHaveBeenCalledWith({
      content: `<@${APPLICANT}> replies:thread_moderation.claim_applicant_approved`,
      allowedMentions: { users: [APPLICANT] },
    });
  });

  it('keeps approval successful when the thread fallback also fails', async () => {
    const f = build();
    f.send.mockRejectedValue(new Error('Applicant DM closed'));
    f.threadSend.mockRejectedValue(new Error('Thread locked'));
    await f.review();
    expect(f.repo.decideClaim).toHaveBeenCalledOnce();
    expectReply(f.buttonSink, 'claim_approved');
    expect(f.logger.error).toHaveBeenCalledTimes(2);
  });

  it('does not publish a rejection in the thread when the DM fails', async () => {
    const f = build();
    Object.assign(f.button, { customId: f.button.customId.replace('approve', 'reject') });
    f.send.mockRejectedValue(new Error('Applicant DM closed'));
    await f.review();
    expectReply(f.buttonSink, 'claim_rejected');
    expect(f.threadSend).not.toHaveBeenCalled();
  });
});

const REVIEWER = '100000000000000010';
const ROLE_MEMBER = '100000000000000011';
const OTHER_ROLE_MEMBER = '100000000000000012';
const ROLE_BOT = '100000000000000013';
const REVIEWER_ROLE = '100000000000000020';

interface Reviewers {
  claimReviewerUserIds: string[];
  claimReviewerRoleIds: string[];
}
const NO_REVIEWERS: Reviewers = { claimReviewerUserIds: [], claimReviewerRoleIds: [] };
function settingsRuntime(threadManagement: Reviewers, enabled = true) {
  return {
    get: (id: string) => (id === GUILD ? { settings: { threadManagement } } : undefined),
    isEnabled: () => enabled,
  };
}

/** Server settings listing `threadManagement` reviewers, over `members`. */
const withReviewers = (
  f: ReturnType<typeof build>,
  threadManagement: Reviewers,
  members: readonly FakeMember[] = REVIEWER_MEMBERS,
) => {
  Object.assign(f.bot, { guildSettings: settingsRuntime(threadManagement) });
  withMembers(f, members);
};
const REVIEWER_MEMBERS = [
  ...SERVER_MEMBERS,
  member(REVIEWER, [REVIEWER_ROLE]),
  member(OTHER_ROLE_MEMBER, [REVIEWER_ROLE]),
  member(ROLE_MEMBER, [REVIEWER_ROLE]),
  member(ROLE_BOT, [REVIEWER_ROLE], true),
].map((entry) => (entry.id === APPLICANT ? member(APPLICANT, [REVIEWER_ROLE]) : entry));

describe('thread_claim with server claim reviewers', () => {
  it('falls back to the server managers while the list is empty', async () => {
    const f = build();
    withReviewers(f, NO_REVIEWERS);
    await f.execute();
    expectReply(f.commandSink, 'claim_submitted');
    expect(f.fetchUser.mock.calls.map(([id]) => id)).toEqual([GUILD_OWNER, MANAGER, OTHER_MANAGER]);
  });

  it('refuses when the server settings are not loaded', async () => {
    const f = build();
    Object.assign(f.bot, { guildSettings: { get: () => undefined, isEnabled: () => true } });
    await f.execute();
    expectReply(f.commandSink, 'unavailable');
    expect(f.repo.createClaim).not.toHaveBeenCalled();
  });

  it('DMs listed members and role members once each, instead of managers, without bots or the applicant', async () => {
    const f = build();
    withReviewers(f, { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [REVIEWER_ROLE] });
    await f.execute();
    expectReply(f.commandSink, 'claim_submitted');
    expect(f.fetchUser.mock.calls.map(([id]) => id)).toEqual([
      REVIEWER,
      ROLE_MEMBER,
      OTHER_ROLE_MEMBER,
    ]);
    expect(f.repo.bindClaimNotices).toHaveBeenCalledWith(BOT, THREAD, expect.any(String), [
      expect.objectContaining({ admin_id: REVIEWER }),
      expect.objectContaining({ admin_id: ROLE_MEMBER }),
      expect.objectContaining({ admin_id: OTHER_ROLE_MEMBER }),
    ]);
  });

  it.each([
    ['listed reviewers', true, 'claim_too_many_reviewers'],
    ['server managers', false, 'claim_too_many_managers'],
  ])(
    `refuses without a record when more than ${MAX_CLAIM_RECIPIENTS} %s qualify`,
    async (_name, listed, key) => {
      const f = build();
      const crowd = Array.from({ length: MAX_CLAIM_RECIPIENTS }, (_, index) =>
        member(
          `2000000000000000${String(index).padStart(2, '0')}`,
          [REVIEWER_ROLE],
          false,
          PermissionFlagsBits.ManageGuild,
        ),
      );
      withReviewers(
        f,
        listed
          ? { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [REVIEWER_ROLE] }
          : NO_REVIEWERS,
        [member(APPLICANT), member(REVIEWER), member(GUILD_OWNER), ...crowd],
      );
      await f.execute();
      expect(f.fetchUser).not.toHaveBeenCalled();
      expect(f.repo.createClaim).not.toHaveBeenCalled();
      expectReply(f.commandSink, key);
    },
  );

  it(`notifies exactly ${MAX_CLAIM_RECIPIENTS} reviewers at the cap`, async () => {
    const f = build();
    const crowd = Array.from({ length: MAX_CLAIM_RECIPIENTS - 1 }, (_, index) =>
      member(
        `2000000000000000${String(index).padStart(2, '0')}`,
        [],
        false,
        PermissionFlagsBits.ManageGuild,
      ),
    );
    withReviewers(f, NO_REVIEWERS, [member(APPLICANT), member(GUILD_OWNER), ...crowd]);
    await f.execute();
    const recipients = f.fetchUser.mock.calls.map(([id]) => id);
    expect(recipients).toHaveLength(MAX_CLAIM_RECIPIENTS);
    expect(recipients[0]).toBe(GUILD_OWNER);
  });

  it('refuses without a record when every listed reviewer is gone, without falling back', async () => {
    const f = build();
    withReviewers(
      f,
      { claimReviewerUserIds: ['100000000000000099'], claimReviewerRoleIds: [REVIEWER_ROLE] },
      [
        member(APPLICANT, [REVIEWER_ROLE]),
        member(ROLE_BOT, [REVIEWER_ROLE], true),
        member(GUILD_OWNER),
        member(MANAGER, [], false, PermissionFlagsBits.ManageGuild),
      ],
    );
    await f.execute();
    expectReply(f.commandSink, 'claim_no_reviewers');
    expect(f.repo.createClaim).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  it('marks the request delivery_failed when no reviewer can be DMed', async () => {
    const f = build();
    withReviewers(f, { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] });
    f.send.mockRejectedValue(new Error('DM closed'));
    await f.execute();
    expectReply(f.commandSink, 'claim_delivery_failed');
    expect(f.repo.failClaimDelivery).toHaveBeenCalledWith(BOT, THREAD, expect.any(String));
  });
});

describe('thread_claim review authority', () => {
  const reviewAs = (f: ReturnType<typeof build>, userId: string) => {
    f.claim.notices = [{ admin_id: userId, channel_id: 'dm', message_id: 'message' }];
    Object.assign(f.button.user, { id: userId });
  };
  const approvedBy = (f: ReturnType<typeof build>, userId: string) => {
    expect(f.repo.decideClaim).toHaveBeenCalledWith(
      BOT,
      THREAD,
      CLAIM,
      userId,
      'dm',
      'message',
      true,
      NOW,
    );
    expectReply(f.buttonSink, 'claim_approved');
  };

  it.each([
    ['the server owner', GUILD_OWNER],
    ['a Manage Server holder', MANAGER],
    ['an Administrator', OTHER_MANAGER],
  ])('lets %s decide by default', async (_name, userId) => {
    const f = build();
    withReviewers(f, NO_REVIEWERS);
    reviewAs(f, userId);
    await f.review();
    expect(f.fetchMember).toHaveBeenCalledWith({ user: userId, force: true });
    approvedBy(f, userId);
  });

  it.each([
    ['a listed member', { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] }],
    ['a reviewer role holder', { claimReviewerUserIds: [], claimReviewerRoleIds: [REVIEWER_ROLE] }],
  ])('lets %s decide from their own card', async (_name, reviewers) => {
    const f = build();
    withReviewers(f, reviewers);
    reviewAs(f, REVIEWER);
    await f.review();
    approvedBy(f, REVIEWER);
  });

  it.each([
    [
      'was removed from the list',
      [member(REVIEWER), member(ROLE_MEMBER)],
      { claimReviewerUserIds: [ROLE_MEMBER], claimReviewerRoleIds: [] },
    ],
    [
      'lost the reviewer role',
      [member(REVIEWER)],
      { claimReviewerUserIds: [], claimReviewerRoleIds: [REVIEWER_ROLE] },
    ],
    ['left the server', [], { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] }],
    [
      'is a bot',
      [member(REVIEWER, [], true)],
      { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] },
    ],
    ['lost Manage Server under the default', [member(REVIEWER)], NO_REVIEWERS],
  ] as const)(
    'refuses a reviewer who %s since the card was sent',
    async (_name, members, reviewers) => {
      const f = build();
      withReviewers(
        f,
        {
          claimReviewerUserIds: [...reviewers.claimReviewerUserIds],
          claimReviewerRoleIds: [...reviewers.claimReviewerRoleIds],
        },
        [member(APPLICANT), ...members],
      );
      reviewAs(f, REVIEWER);
      await f.review();
      expectReply(f.buttonSink, 'claim_reviewer_only');
      expect(f.repo.decideClaim).not.toHaveBeenCalled();
    },
  );

  it('does not let a bot admin decide a new claim when they are not a reviewer', async () => {
    const f = build();
    withReviewers(f, { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] });
    reviewAs(f, ADMIN);
    await f.review();
    expectReply(f.buttonSink, 'claim_reviewer_only');
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
  });

  it('keeps a claim created before server reviewers decidable by the bot admin who received it', async () => {
    const f = build();
    withReviewers(f, { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] });
    delete f.claim.review_scope;
    reviewAs(f, ADMIN);
    await f.review();
    approvedBy(f, ADMIN);
  });

  it('does not let a reviewer decide a claim created before server reviewers', async () => {
    const f = build();
    withReviewers(f, { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] });
    delete f.claim.review_scope;
    reviewAs(f, REVIEWER);
    await f.review();
    expectReply(f.buttonSink, 'claim_reviewer_only');
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
  });

  it("does not let a reviewer act on another recipient's card", async () => {
    const f = build();
    withReviewers(f, { claimReviewerUserIds: [REVIEWER], claimReviewerRoleIds: [] });
    Object.assign(f.button.user, { id: REVIEWER });
    await f.review();
    expectReply(f.buttonSink, 'claim_stale');
    expect(f.repo.decideClaim).not.toHaveBeenCalled();
  });
});
