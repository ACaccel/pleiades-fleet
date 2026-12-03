/**
 * `/reply add` against an in-memory auto-reply store. Every refusal stays
 * private; only a new entry's confirmation is public, and adding never
 * duplicates an entry.
 */
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';

import AddReply from '../../../../src/handlers/commands/reply/actions/add';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import {
  buildReplyStore,
  keywordEntry,
  randomEntry,
  type Failure,
  type StoredReply,
} from './store-fake';

const GUILD_ID = 'g-1';

interface RunInput {
  readonly userId?: string;
  readonly permissions?: readonly bigint[];
  readonly fail?: Failure;
  /** The bot's raw config, where the `auto_reply` caps live. */
  readonly config?: unknown;
  /** `false`: no database; `'disabled'`: the guild's connection was disabled. */
  readonly db?: false | 'disabled';
  readonly options?: Readonly<Record<string, string>>;
}

const add = async (rows: readonly StoredReply[], input: RunInput = {}) => {
  const { store, reply } = buildReplyStore(rows, input.fail);
  const { bot } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    isAdmin: (id: string) => id === 'admin',
    ...(input.config === undefined ? {} : { config: input.config }),
    getRepos: (id: string) => (id === GUILD_ID && input.db === undefined ? { reply } : undefined),
    connectionManager: {
      isDisabled: () => (input.db === 'disabled' ? { traceId: 'tr4ce1' } : undefined),
    },
  });
  const sink = newInteractionSink();
  await new AddReply().execute(
    buildChatInputInteraction({
      commandName: 'reply',
      userId: input.userId ?? 'author',
      options: input.options ?? { keyword: 'hi', reply: '@everyone' },
      ...(input.permissions === undefined ? {} : { memberPermissions: input.permissions }),
      sink,
    }),
    bot,
  );
  return { sink, store, refusal: sink.editReplies[0]?.content };
};

const owned = (count: number, owner: string): StoredReply[] =>
  Array.from({ length: count }, (_, i) => keywordEntry(`k${String(i)}`, `r${String(i)}`, owner));

describe('/reply add', () => {
  it('stores a keyword entry under its author and confirms it publicly without pinging', async () => {
    const { sink, store } = await add([], { userId: 'writer' });

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(sink.deletes).toEqual(['@original']);
    expect(sink.followUps).toEqual([
      {
        content: 'replies:add_reply.added:{"input":"hi","reply":"@everyone"}',
        allowedMentions: { parse: [] },
      },
    ]);
    expect(store).toEqual([
      expect.objectContaining({ type: 'keyword', input: 'hi', created_by: 'writer' }),
    ]);
  });

  it('stores a random entry without a keyword', async () => {
    const { sink, store } = await add([], { options: { type: 'random', reply: 'boo' } });

    expect(sink.followUps[0]?.content).toBe('replies:add_reply.added_random:{"reply":"boo"}');
    expect(store).toEqual([expect.objectContaining({ type: 'random', reply: 'boo' })]);
    expect(store[0]).not.toHaveProperty('input');
  });

  it.each([
    ['a keyword entry without a keyword', { reply: 'x' }, 'keyword_required'],
    ['a keyword entry with a blank keyword', { reply: 'x', keyword: '  ' }, 'keyword_required'],
    [
      'a random entry with a keyword',
      { type: 'random', keyword: 'k', reply: 'x' },
      'keyword_not_allowed',
    ],
  ])('refuses %s privately', async (_label, options, key) => {
    const { sink, store, refusal } = await add([], { options });

    expect(refusal).toBe(`replies:add_reply.${key}`);
    expect(sink.followUps).toEqual([]);
    expect(store).toEqual([]);
  });

  it('refuses a duplicate privately and leaves the store unchanged', async () => {
    const { sink, store, refusal } = await add([keywordEntry('hi', '@everyone')]);

    expect(refusal).toBe('replies:add_reply.already_exists:{"input":"hi","reply":"@everyone"}');
    expect(sink.followUps).toEqual([]);
    expect(store).toHaveLength(1);
  });

  it('tells a random duplicate apart from a keyword entry with the same text', async () => {
    const duplicate = await add([randomEntry('boo')], {
      options: { type: 'random', reply: 'boo' },
    });
    expect(duplicate.refusal).toBe('replies:add_reply.already_exists_random:{"reply":"boo"}');

    const keyword = await add([keywordEntry('hi', 'boo')], {
      options: { type: 'random', reply: 'boo' },
    });
    expect(keyword.store).toHaveLength(2);
  });

  describe('caps', () => {
    const config = { auto_reply: { maxRepliesPerMember: 3, maxRepliesPerGuild: 5 } };

    it('refuses privately once a member holds the per-member cap', async () => {
      const { sink, store, refusal } = await add(owned(3, 'writer'), { userId: 'writer', config });

      expect(refusal).toBe('replies:add_reply.member_limit:{"max":3}');
      expect(sink.followUps).toEqual([]);
      expect(store).toHaveLength(3);
    });

    it('lets a member below the cap add, counting only their own entries', async () => {
      const { store } = await add([...owned(2, 'writer'), ...owned(2, 'other')], {
        userId: 'writer',
        config,
      });

      expect(store).toHaveLength(5);
    });

    it.each([
      ['a bot admin', { userId: 'admin' }],
      [
        'a member with Manage Messages',
        { userId: 'mod', permissions: [PermissionFlagsBits.ManageMessages] },
      ],
    ])('exempts %s from the per-member cap', async (_label, who) => {
      const { store } = await add(owned(3, who.userId), { ...who, config });

      expect(store).toHaveLength(4);
    });

    it.each([
      ['an ordinary member', { userId: 'writer' }],
      ['a bot admin', { userId: 'admin' }],
      [
        'a member with Manage Messages',
        { userId: 'mod', permissions: [PermissionFlagsBits.ManageMessages] },
      ],
    ])('applies the per-guild cap to %s', async (_label, who) => {
      const { store, refusal } = await add(owned(5, 'other'), { ...who, config });

      expect(refusal).toBe('replies:add_reply.guild_limit:{"max":5}');
      expect(store).toHaveLength(5);
    });

    it('answers a duplicate as already existing even at the cap', async () => {
      const { refusal } = await add([...owned(2, 'writer'), keywordEntry('hi', '@everyone')], {
        userId: 'writer',
        config,
      });

      expect(refusal).toContain('already_exists');
    });

    it('falls back to the defaults of 50 per member and 1000 per guild', async () => {
      const member = await add(owned(50, 'writer'), { userId: 'writer' });
      expect(member.refusal).toBe('replies:add_reply.member_limit:{"max":50}');

      const guild = await add(owned(1000, 'other'), { userId: 'writer' });
      expect(guild.refusal).toBe('replies:add_reply.guild_limit:{"max":1000}');
    });

    it('turns a count failure into the trace-stamped failure reply', async () => {
      const { store, refusal } = await add([], { fail: 'count', config });

      expect(refusal).toMatch(/^replies:add_reply\.failed:/);
      expect(store).toEqual([]);
    });
  });

  it.each(['find', 'create'] as const)(
    'turns a %s failure into the trace-stamped failure reply',
    async (fail) => {
      const { store, refusal } = await add([], { fail });

      expect(refusal).toMatch(/^replies:add_reply\.failed:\{"traceId":"[0-9a-z]{6}"\}$/);
      expect(store).toEqual([]);
    },
  );

  it('answers a guild without a database', async () => {
    expect((await add([], { db: false })).refusal).toBe('errors:db.not_found');
  });

  it('names the trace of a disabled guild connection', async () => {
    expect((await add([], { db: 'disabled' })).refusal).toBe(
      'errors:db.guild_disabled:{"traceId":"tr4ce1"}',
    );
  });
});
