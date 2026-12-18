import { describe, expect, it, vi } from 'vitest';
import {
  ComponentType,
  MessageFlags,
  PermissionFlagsBits,
  type ActionRowBuilder,
  type ButtonBuilder,
} from 'discord.js';
import { err, ok, type Result } from '../../../src/core/result';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import type { ThreadBlock } from '../../../src/persistence/repositories/thread-moderation.repo';
import ThreadBan from '../../../src/handlers/commands/thread/actions/ban';
import ThreadAllow from '../../../src/handlers/commands/thread/actions/allow';
import ThreadList from '../../../src/handlers/commands/thread/actions/list';
import thread_users from '../../../src/handlers/modals/thread_users';
import { buildFakeBot, echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  buildModalSubmitInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';

const dbErr = (message: string) =>
  err(databaseErrorFrom(new Error(message), { operation: 'test' }));

const OWNER = '100000000000000001';
const TARGET = '100000000000000002';
const OTHER = '100000000000000003';
const ADMIN = '100000000000000004';

interface BuildOptions {
  /** Who runs the command; the thread owner by default. */
  readonly actor?: string;
  /** The `user` option when one member, else the members chosen in the form. */
  readonly users?: readonly string[];
  /** The `duration` option, and the ban length typed in the form. */
  readonly duration?: string;
  /** Whether the command runs inside a thread. */
  readonly inThread?: boolean;
}

const build = (opts: BuildOptions = {}) => {
  // The repo mocks run over this set, so a test reads back who ended up
  // restricted rather than only which repo method was called.
  const blocked = new Set<string>([TARGET, OTHER]);
  // Timed vote bans: user ID to the epoch milliseconds the ban ends.
  const timed = new Map<string, number>();
  const setBlocked = vi.fn(
    async (
      _bot: string,
      _thread: string,
      users: string[],
      enabled: boolean,
      _now: number,
      _actor?: string,
    ): Promise<Result<void>> => {
      for (const user of users) {
        if (enabled) blocked.add(user);
        else blocked.delete(user);
        timed.delete(user);
      }
      return ok(undefined);
    },
  );
  const setBlockedUntil = vi.fn(
    async (
      _bot: string,
      _thread: string,
      users: readonly string[],
      until: number,
      _now: number,
      _actor?: string,
    ): Promise<Result<void>> => {
      for (const user of users) {
        blocked.delete(user);
        timed.set(user, until);
      }
      return ok(undefined);
    },
  );
  const listBlocked = vi.fn(
    async (_bot: string, _thread: string, now: number): Promise<Result<ThreadBlock[]>> =>
      ok([
        ...[...blocked].map((userId) => ({ userId })),
        ...[...timed]
          .filter(([, until]) => until > now)
          .map(([userId, until]) => ({ userId, until })),
      ]),
  );
  const isManager = vi.fn(
    async (_bot: string, _thread: string, _user: string): Promise<Result<boolean>> => ok(false),
  );
  const has = vi.fn().mockReturnValue(true);
  const thread = { id: 'thread', ownerId: OWNER, permissionsFor: () => ({ has }) };
  const fetchMember = vi.fn().mockResolvedValue({ user: { bot: false } });
  const fetchMe = vi.fn().mockResolvedValue({});
  const fetchThread = vi.fn().mockResolvedValue(thread);
  const { bot, logger } = buildFakeBot({
    clientId: 'this-bot',
    threadModerationEnabled: true,
    isAdmin: (id: string) => id === ADMIN,
    getRepos: () => ({
      threadModeration: { setBlocked, setBlockedUntil, listBlocked, isManager },
    }),
  });
  const guild = buildGuild({ id: 'guild' });
  Object.assign(guild.members, { fetchMe, fetch: fetchMember });
  const channel = {
    id: 'thread',
    ownerId: OWNER,
    isThread: () => opts.inThread ?? true,
    fetch: fetchThread,
  };
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    userId: opts.actor ?? OWNER,
    guild,
    channel,
    options: opts.duration === undefined ? {} : { duration: opts.duration },
    sink,
  });
  const getInteger = vi.fn().mockReturnValue(null);
  const users = opts.users ?? [TARGET];
  Object.assign(interaction.options, {
    getUser: () => (users.length === 1 ? { id: users[0] } : null),
    getInteger,
  });
  /** Submit the member form with `users` (or `values`) as `type`. */
  const submit = async (
    action: string,
    values: readonly string[] = users,
    type: number = ComponentType.UserSelect,
  ) =>
    new thread_users().execute(
      buildModalSubmitInteraction({
        customId: `thread_users|${action}`,
        userId: opts.actor ?? OWNER,
        guild,
        channel: channel as never,
        selects: { users: { type, values } },
        // Only the ban form has the ban length field.
        ...(action === 'ban' ? { textInputs: { duration: opts.duration ?? '' } } : {}),
        sink,
      }),
      bot,
    );
  return {
    bot,
    logger,
    interaction,
    submit,
    sink,
    blocked,
    timed,
    getInteger,
    setBlocked,
    setBlockedUntil,
    isManager,
    listBlocked,
    thread,
    has,
    fetchMe,
    fetchMember,
    fetchThread,
  };
};

type Built = ReturnType<typeof build>;

const expectReply = (f: Built, key: string): void => {
  expect(f.sink.editReplies.at(-1)).toEqual({
    content: `replies:thread_moderation.${key}`,
    allowedMentions: { parse: [] },
  });
};

describe('thread moderation commands', () => {
  it('allows the refreshed thread owner to ban several distinct users in this bot only', async () => {
    const f = build({ users: [TARGET, OTHER, TARGET] });
    f.blocked.clear();
    await f.submit('ban');
    expect(f.sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(f.fetchThread).toHaveBeenCalledOnce();
    expect(f.has).toHaveBeenCalledWith([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.ManageMessages,
    ]);
    expect(f.setBlocked).toHaveBeenCalledWith(
      'this-bot',
      'thread',
      [TARGET, OTHER],
      true,
      expect.any(Number),
    );
    expect([...f.blocked]).toEqual([TARGET, OTHER]);
    expectReply(f, 'banned');
  });

  it.each([
    ['1s', 1],
    ['90s', 90],
    ['1h30m', 5400],
    [' 2D ', 172_800],
    ['365d', 31_536_000],
  ])('bans for %s and says when the ban ends', async (duration, length) => {
    const f = build({ duration });
    Object.assign(f.bot, { translator: echoTranslatorWithParams() });
    f.blocked.clear();
    await new ThreadBan().execute(f.interaction, f.bot);
    expect(f.setBlocked).not.toHaveBeenCalled();
    const [, , users, until, now] = f.setBlockedUntil.mock.calls[0]!;
    expect(f.setBlockedUntil.mock.calls[0]).toHaveLength(5);
    expect(users).toEqual([TARGET]);
    expect(until - now).toBe(length * 1000);
    const seconds = Math.floor(until / 1000);
    expect(f.sink.editReplies.at(-1)?.content).toMatch(/^replies:thread_moderation.banned_until:/u);
    expect(f.sink.editReplies.at(-1)?.content).toContain(`<t:${seconds}:f> (<t:${seconds}:R>)`);
    expect(f.timed.get(TARGET)).toBe(until);
  });

  it('applies the ban length typed in the form to every chosen member', async () => {
    const f = build({ users: [TARGET, OTHER], duration: '45m' });
    f.blocked.clear();
    await f.submit('ban');
    expect(f.setBlockedUntil).toHaveBeenCalledWith(
      'this-bot',
      'thread',
      [TARGET, OTHER],
      expect.any(Number),
      expect.any(Number),
    );
    expect([...f.timed.keys()]).toEqual([TARGET, OTHER]);
    expectReply(f, 'banned_until');
  });

  it('prefills the form with the duration option and leaves it out of the allow form', async () => {
    const texts = (f: Built): unknown[] =>
      JSON.stringify((f.sink.modals[0] as { toJSON: () => unknown }).toJSON()).match(
        /"custom_id":"duration"[^}]*/gu,
      ) ?? [];
    const ban = build({ users: [], duration: '2h' });
    await new ThreadBan().execute(ban.interaction, ban.bot);
    expect(texts(ban)).toHaveLength(1);
    expect(String(texts(ban)[0])).toContain('"value":"2h"');
    const allow = build({ users: [], duration: '2h' });
    await new ThreadAllow().execute(allow.interaction, allow.bot);
    expect(texts(allow)).toEqual([]);
  });

  it.each(['0s', '366d', '365d1s', '90', 'soon', '1h1h'])(
    'refuses the ban length %s without changing restrictions',
    async (duration) => {
      const f = build({ duration });
      await new ThreadBan().execute(f.interaction, f.bot);
      expectReply(f, 'invalid_duration');
      expect(f.setBlocked).not.toHaveBeenCalled();
      expect(f.setBlockedUntil).not.toHaveBeenCalled();
    },
  );

  it('rechecks a delegated manager on a timed ban and reports a lost grant', async () => {
    const f = build({ actor: OTHER, duration: '1h' });
    Object.assign(f.bot, { translator: echoTranslatorWithParams() });
    f.isManager.mockImplementation(async (_botId, _threadId, userId) => ok(userId === OTHER));
    f.setBlockedUntil.mockResolvedValue(dbErr('Manager authority revoked'));
    await new ThreadBan().execute(f.interaction, f.bot);
    expect(f.setBlockedUntil.mock.calls[0]?.[5]).toBe(OTHER);
    expect(f.sink.editReplies.at(-1)).toEqual({
      content: expect.stringMatching(/^replies:thread_moderation.failed:.*traceId/u),
    });
  });

  it('ignores a duration on allow and refuses a ban form without its length field', async () => {
    const f = build({ duration: 'soon' });
    await new ThreadAllow().execute(f.interaction, f.bot);
    expectReply(f, 'allowed');
    expect(f.setBlockedUntil).not.toHaveBeenCalled();
    await new thread_users().execute(
      buildModalSubmitInteraction({
        customId: 'thread_users|ban',
        userId: OWNER,
        guild: buildGuild({ id: 'guild' }),
        selects: { users: { type: ComponentType.UserSelect, values: [TARGET] } },
        sink: f.sink,
      }),
      f.bot,
    );
    expect(f.sink.replies.at(-1)?.content).toBe('replies:thread_moderation.invalid_users');
    expect(f.setBlocked).toHaveBeenCalledOnce();
  });

  it('allows a configured admin who is not the owner', async () => {
    const f = build({ actor: ADMIN });
    f.blocked.clear();
    await new ThreadBan().execute(f.interaction, f.bot);
    expect(f.setBlocked).toHaveBeenCalledOnce();
    expect([...f.blocked]).toEqual([TARGET]);
    expectReply(f, 'banned');
  });

  it('denies other users without writing', async () => {
    const f = build({ actor: OTHER });
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'forbidden');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('restores absent members without needing deletion permissions', async () => {
    const f = build();
    f.has.mockReturnValue(false);
    f.fetchMember.mockRejectedValue(new Error('Member left'));
    await new ThreadAllow().execute(f.interaction, f.bot);
    expect(f.fetchMember).not.toHaveBeenCalled();
    expect(f.setBlocked).toHaveBeenCalledWith(
      'this-bot',
      'thread',
      [TARGET],
      false,
      expect.any(Number),
    );
    expect([...f.blocked]).toEqual([OTHER]);
    expectReply(f, 'allowed');
  });

  it('lifts a timed vote ban with the same allow write', async () => {
    const f = build();
    f.blocked.clear();
    f.timed.set(TARGET, Date.now() + 3_600_000);
    const before = Date.now();
    await new ThreadAllow().execute(f.interaction, f.bot);
    const now = f.setBlocked.mock.calls[0]?.[4] ?? 0;
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
    expect(f.setBlocked).toHaveBeenCalledWith('this-bot', 'thread', [TARGET], false, now);
    expect(f.timed.size).toBe(0);
    expectReply(f, 'allowed');
  });

  it('denies a ban if the bot cannot delete messages', async () => {
    const f = build();
    f.has.mockReturnValue(false);
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'missing_permissions');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it.each([OWNER, ADMIN])(
    'rejects an entire batch containing protected user %s',
    async (protectedId) => {
      const f = build({ users: [TARGET, protectedId] });
      await f.submit('ban');
      expectReply(f, 'protected_user');
      expect(f.setBlocked).not.toHaveBeenCalled();
    },
  );

  it('protects bot accounts', async () => {
    const f = build();
    f.fetchMember.mockResolvedValue({ user: { bot: true } });
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'protected_user');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty selection', [], ComponentType.UserSelect],
    ['a value that is not a snowflake', ['123'], ComponentType.UserSelect],
    ['a forged role select', [TARGET], ComponentType.RoleSelect],
    [
      'more than twenty members',
      Array.from({ length: 21 }, (_, i) => String(100000000000000000n + BigInt(i))),
      ComponentType.UserSelect,
    ],
  ])('rejects %s from the form', async (_label, values, type) => {
    const f = build();
    await f.submit('ban', values, type);
    const reply = f.sink.replies.at(-1) ?? f.sink.editReplies.at(-1);
    expect(reply?.content).toBe('replies:thread_moderation.invalid_users');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('refuses a forged form action', async () => {
    const f = build();
    await f.submit('purge');
    expect(f.sink.replies.at(-1)?.content).toBe('replies:thread_moderation.invalid_users');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('opens the member form without a user for someone who may manage the thread', async () => {
    const f = build({ users: [] });
    await new ThreadBan().execute(f.interaction, f.bot);
    const modal = (f.sink.modals[0] as { toJSON: () => { custom_id: string } }).toJSON();
    expect(modal.custom_id).toBe('thread_users|ban');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it.each([
    ['a member who may not manage the thread', { actor: OTHER }, 'forbidden'],
    ['use outside a thread', { inThread: false }, 'thread_only'],
  ] as const)('refuses %s before opening the form', async (_label, opts, key) => {
    const f = build({ users: [], ...opts });
    await new ThreadAllow().execute(f.interaction, f.bot);
    expect(f.sink.modals).toEqual([]);
    expect(f.sink.replies).toEqual([
      {
        content: `replies:thread_moderation.${key}`,
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      },
    ]);
  });

  it('requires a thread', async () => {
    const f = build({ inThread: false });
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'thread_only');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('requires this bot to enable moderation', async () => {
    const f = build();
    Object.defineProperty(f.bot, 'threadModerationEnabled', { value: false });
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'disabled');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('rejects the whole batch when a member has left the server', async () => {
    const f = build();
    f.fetchMember.mockRejectedValue({ code: 10007 });
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'unknown_member');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('reports unavailable repositories', async () => {
    const f = build();
    vi.spyOn(f.bot, 'getRepos').mockReturnValue(undefined);
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'unavailable');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('logs storage errors and does not claim success', async () => {
    const f = build();
    Object.assign(f.bot, { translator: echoTranslatorWithParams() });
    f.setBlocked.mockResolvedValue(dbErr('Write failed'));
    await new ThreadBan().execute(f.interaction, f.bot);
    const content = f.sink.editReplies[0]?.content ?? '';
    const match = /^replies:thread_moderation\.failed:\{"traceId":"([a-z0-9]{6})"\}$/u.exec(
      content,
    );
    expect(match).not.toBeNull();
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining(`traceId=${match?.[1]}`));
    expect(f.logger.error).toHaveBeenCalledOnce();
  });
});

describe('thread_list', () => {
  it.each([OWNER, ADMIN])(
    'lets authorized user %s privately list this bot and thread only',
    async (actor) => {
      const f = build({ actor });
      await new ThreadList().execute(f.interaction, f.bot);
      expect(f.sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
      expect(f.fetchThread).toHaveBeenCalledOnce();
      expect(f.listBlocked).toHaveBeenCalledWith('this-bot', 'thread', expect.any(Number));
      expect(f.sink.editReplies.at(-1)).toEqual({
        content: `replies:thread_moderation.list_header\n<@${TARGET}> (\`${TARGET}\`)\n<@${OTHER}> (\`${OTHER}\`)`,
        allowedMentions: { parse: [] },
        components: expect.any(Array),
      });
      expect(f.setBlocked).not.toHaveBeenCalled();
    },
  );

  it('uses the refreshed thread owner for authorization', async () => {
    const f = build();
    f.fetchThread.mockResolvedValue({ ...f.thread, ownerId: OTHER });
    await new ThreadList().execute(f.interaction, f.bot);
    expectReply(f, 'forbidden');
    expect(f.listBlocked).not.toHaveBeenCalled();
  });

  it('denies other users before querying the ban list', async () => {
    const f = build({ actor: OTHER });
    await new ThreadList().execute(f.interaction, f.bot);
    expectReply(f, 'forbidden');
    expect(f.listBlocked).not.toHaveBeenCalled();
  });

  it('requires a thread', async () => {
    const f = build({ inThread: false });
    await new ThreadList().execute(f.interaction, f.bot);
    expectReply(f, 'thread_only');
    expect(f.listBlocked).not.toHaveBeenCalled();
  });

  it('requires moderation to be enabled for this bot', async () => {
    const f = build();
    Object.defineProperty(f.bot, 'threadModerationEnabled', { value: false });
    await new ThreadList().execute(f.interaction, f.bot);
    expectReply(f, 'disabled');
    expect(f.listBlocked).not.toHaveBeenCalled();
  });

  it('reports unavailable repositories', async () => {
    const f = build();
    vi.spyOn(f.bot, 'getRepos').mockReturnValue(undefined);
    await new ThreadList().execute(f.interaction, f.bot);
    expectReply(f, 'unavailable');
    expect(f.listBlocked).not.toHaveBeenCalled();
  });

  it('lists persisted IDs without fetching members or requiring deletion permissions', async () => {
    const f = build();
    f.has.mockReturnValue(false);
    f.fetchMember.mockRejectedValue(new Error('Member left'));
    await new ThreadList().execute(f.interaction, f.bot);
    expect(f.fetchMember).not.toHaveBeenCalled();
    expect(f.fetchMe).not.toHaveBeenCalled();
    expect(f.has).not.toHaveBeenCalled();
    expect(f.sink.editReplies[0]?.content).toContain(`<@${TARGET}>`);
  });

  it('shows when each timed vote ban ends and hides expired ones', async () => {
    const f = build();
    Object.assign(f.bot, { translator: echoTranslatorWithParams() });
    const third = '100000000000000005';
    const until = Date.now() + 3_600_000;
    f.timed.set(third, until);
    f.timed.set('100000000000000006', Date.now() - 1);
    await new ThreadList().execute(f.interaction, f.bot);
    const lines = (f.sink.editReplies.at(-1)?.content ?? '').split('\n');
    const seconds = Math.floor(until / 1000);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe(`<@${TARGET}> (\`${TARGET}\`)`);
    expect(lines[3]).toBe(
      `replies:thread_moderation.list_entry_until:${JSON.stringify({
        user: `<@${third}> (\`${third}\`)`,
        until: `<t:${seconds}:f> (<t:${seconds}:R>)`,
      })}`,
    );
  });

  it('explains when no users are banned', async () => {
    const f = build();
    f.blocked.clear();
    await new ThreadList().execute(f.interaction, f.bot);
    expect(f.sink.editReplies.at(-1)).toEqual(
      expect.objectContaining({
        content: 'replies:thread_moderation.list_empty',
      }),
    );
  });

  it('starts long lists at page one with navigation controls', async () => {
    const f = build();
    const users = Array.from({ length: 21 }, (_, i) => String(100000000000000010n + BigInt(i)));
    f.blocked.clear();
    for (const user of users) f.blocked.add(user);
    await new ThreadList().execute(f.interaction, f.bot);
    const reply = f.sink.editReplies[0];
    expect(reply?.content).toContain(users[19]);
    expect(reply?.content).not.toContain(users[20]);
    const row = reply?.components?.[0] as ActionRowBuilder<ButtonBuilder>;
    expect(row.toJSON().components).toEqual([
      expect.objectContaining({ disabled: true }),
      expect.objectContaining({ disabled: false }),
      expect.objectContaining({ disabled: false, custom_id: `thread_list|${OWNER}|thread|2` }),
    ]);
    expect(f.getInteger).not.toHaveBeenCalled();
  });

  it('allows a delegated manager to list restrictions', async () => {
    const f = build({ actor: OTHER });
    f.isManager.mockResolvedValue(ok(true));
    await new ThreadList().execute(f.interaction, f.bot);
    expect(f.isManager).toHaveBeenCalledWith('this-bot', 'thread', OTHER);
    expect(f.listBlocked).toHaveBeenCalledOnce();
    expect(f.sink.editReplies[0]?.content).toContain(`<@${TARGET}>`);
  });

  it('lets a delegated manager ban and restore other users', async () => {
    const f = build({ actor: OTHER });
    f.blocked.clear();
    f.isManager.mockImplementation(async (_botId, _threadId, userId) => ok(userId === OTHER));
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'banned');
    expect([...f.blocked]).toEqual([TARGET]);
    await new ThreadAllow().execute(f.interaction, f.bot);
    expectReply(f, 'allowed');
    expect(f.blocked.size).toBe(0);
    expect(f.setBlocked.mock.calls).toEqual([
      ['this-bot', 'thread', [TARGET], true, expect.any(Number), OTHER],
      ['this-bot', 'thread', [TARGET], false, expect.any(Number), OTHER],
    ]);
  });

  it.each([ThreadBan, ThreadAllow])(
    'does not report success when a delegate loses authority before the atomic write (%s)',
    async (Handler) => {
      const f = build({ actor: OTHER });
      Object.assign(f.bot, { translator: echoTranslatorWithParams() });
      f.isManager.mockImplementation(async (_botId, _threadId, userId) => ok(userId === OTHER));
      f.setBlocked.mockResolvedValue(dbErr('Manager authority revoked'));
      await new Handler().execute(f.interaction, f.bot);
      expect(f.setBlocked).toHaveBeenCalledWith(
        'this-bot',
        'thread',
        [TARGET],
        Handler === ThreadBan,
        expect.any(Number),
        OTHER,
      );
      expect(f.sink.editReplies.at(-1)).toEqual({
        content: expect.stringMatching(/^replies:thread_moderation.failed:.*traceId/u),
      });
      expect(f.logger.error).toHaveBeenCalledOnce();
    },
  );

  it('does not ban users when their protected status cannot be read', async () => {
    const f = build();
    f.isManager.mockResolvedValue(dbErr('Manager lookup failed'));
    await new ThreadBan().execute(f.interaction, f.bot);
    expect(f.setBlocked).not.toHaveBeenCalled();
    expect(f.logger.error).toHaveBeenCalledOnce();
  });

  it('does not ban a delegated manager', async () => {
    const f = build();
    f.isManager.mockResolvedValue(ok(true));
    await new ThreadBan().execute(f.interaction, f.bot);
    expectReply(f, 'protected_user');
    expect(f.setBlocked).not.toHaveBeenCalled();
  });

  it('reports storage errors with a trace ID instead of claiming the list is empty', async () => {
    const f = build();
    Object.assign(f.bot, { translator: echoTranslatorWithParams() });
    f.listBlocked.mockResolvedValue(dbErr('Read failed'));
    await new ThreadList().execute(f.interaction, f.bot);
    const content = f.sink.editReplies[0]?.content ?? '';
    const match = /^replies:thread_moderation\.list_failed:\{"traceId":"([a-z0-9]{6})"\}$/u.exec(
      content,
    );
    expect(match).not.toBeNull();
    expect(content).not.toContain(TARGET);
    expect(f.logger.info).toHaveBeenCalledWith(expect.stringContaining(`traceId=${match?.[1]}`));
    expect(f.logger.error).toHaveBeenCalledOnce();
  });
});
