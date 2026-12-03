/**
 * `/level detail` reads the cached MEE6 leaderboard: no options shows
 * page one, `rank` jumps to its page, `member` shows a card, and an
 * unreadable board or a rank past the end each get their own answer.
 */
/* eslint-disable import-x/first */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags } from 'discord.js';

const { fetchMee6Leaderboard } = vi.hoisted(() => ({ fetchMee6Leaderboard: vi.fn() }));
vi.mock('../../../../src/handlers/commands/level/shared/leaderboard', () => ({
  fetchMee6Leaderboard: (...args: unknown[]) => fetchMee6Leaderboard(...args),
}));

import LevelDetail from '../../../../src/handlers/commands/level/actions/detail';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { ofType, texts } from '../../../helpers/v2-message';
import { board } from './fixtures';

interface MemberOption {
  readonly id: string;
  /** A cached guild member; omitted, the option resolves to a user only. */
  readonly member?: { displayName: string; displayAvatarURL: () => string };
}

interface SentReply {
  readonly content?: string;
  readonly embeds?: readonly unknown[];
  readonly components?: readonly unknown[];
  readonly flags?: unknown;
  readonly allowedMentions?: unknown;
}

const run = async (options: { rank?: number; member?: MemberOption } = {}) => {
  const sink = newInteractionSink();
  const { bot } = buildFakeBot({ translator: echoTranslatorWithParams() });
  const interaction = buildChatInputInteraction({
    sink,
    userId: 'invoker',
    options: options.rank === undefined ? {} : { rank: options.rank },
  });
  const member = options.member;
  // The shared builder has no user-option resolvers; add the two this command reads.
  Object.assign(interaction.options, {
    getUser: (name: string) =>
      name === 'member' && member
        ? {
            id: member.id,
            displayName: 'global',
            displayAvatarURL: () => 'https://cdn.example/user.png',
          }
        : null,
    getMember: (name: string) =>
      name === 'member' && member ? (member.member ?? { user: { id: member.id } }) : null,
  });
  await new LevelDetail().execute(interaction, bot);
  return sink.editReplies[0] as SentReply;
};

/** A refusal replaces the public deferral with a private follow-up. */
const runRefused = async (options: { rank?: number; member?: MemberOption } = {}) => {
  const sink = newInteractionSink();
  const { bot } = buildFakeBot({ translator: echoTranslatorWithParams() });
  const interaction = buildChatInputInteraction({
    sink,
    userId: 'invoker',
    options: options.rank === undefined ? {} : { rank: options.rank },
  });
  const member = options.member;
  Object.assign(interaction.options, {
    getUser: (name: string) => (name === 'member' && member ? { id: member.id } : null),
    getMember: () => null,
  });
  await new LevelDetail().execute(interaction, bot);
  expect(sink.editReplies).toEqual([]);
  expect(sink.deletes).toEqual(['@original']);
  expect(sink.followUps).toHaveLength(1);
  expect(sink.followUps[0]?.flags).toBe(MessageFlags.Ephemeral);
  return sink.followUps[0] as SentReply;
};

/** The V2 message the command edited in, as its flattened components. */
const viewOf = (reply: SentReply) => expectV2Edit(reply);

const buttonsOf = (reply: SentReply) =>
  ofType(viewOf(reply), ComponentType.Button).map(
    (button) => button as unknown as { custom_id: string; disabled?: boolean },
  );

afterEach(() => fetchMee6Leaderboard.mockReset());

describe('/level detail leaderboard', () => {
  it('shows one section per rank with the member avatar, within the component limit', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(25));

    const view = viewOf(await run());

    const sections = ofType(view, ComponentType.Section);
    expect(sections).toHaveLength(10);
    expect(
      sections.map(
        (section) => (section.accessory as unknown as { media: { url: string } }).media.url,
      ),
    ).toEqual(
      Array.from({ length: 10 }, (_, i) => `https://cdn.discordapp.com/avatars/id${i + 1}/hash`),
    );
  });

  it('shows a rank without a usable avatar as plain text', async () => {
    const players = board(3).map((p) => (p.rank === 2 ? { ...p, avatarUrl: '' } : p));
    fetchMee6Leaderboard.mockResolvedValue(players);

    const view = viewOf(await run());

    expect(ofType(view, ComponentType.Section)).toHaveLength(2);
    expect(texts(view).join('\n')).toContain('**user2**');
  });

  it('omits the buttons when everyone fits one page', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(10));

    expect(buttonsOf(await run())).toEqual([]);
  });

  it('shows page one with ◀ disabled and the invoker bound to the buttons', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(25));

    const reply = await run();

    const body = texts(viewOf(reply)).join('\n');
    expect(body).toContain('## replies:level_detail.page_title:{"page":1,"pages":3}');
    expect(body).toContain('🥇 **user1**');
    expect(body).toContain('#10 **user10**');
    expect(body).not.toContain('user11');
    expect(body).toContain('-# replies:level_detail.footer:{"total":"25"}');
    expect(buttonsOf(reply).map((b) => [b.custom_id, b.disabled])).toEqual([
      ['level_page|invoker|1', true],
      ['level_page|invoker|0', true],
      ['level_page|invoker|2', false],
    ]);
    expect(reply.allowedMentions).toEqual({ parse: [] });
  });

  it('opens the page holding the rank and marks it', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(25));

    const reply = await run({ rank: 23 });

    const body = texts(viewOf(reply)).join('\n');
    expect(body).toContain('## replies:level_detail.page_title:{"page":3,"pages":3}');
    expect(body).toContain('→ #23 **__user23__**');
    expect(buttonsOf(reply).map((b) => b.disabled)).toEqual([false, true, true]);
  });

  it('answers out_of_range past the end of the leaderboard', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(1));

    const reply = await runRefused({ rank: 5 });

    expect(reply.content).toBe('replies:level_detail.out_of_range:{"total":1}');
  });

  it('answers empty when nobody is ranked', async () => {
    fetchMee6Leaderboard.mockResolvedValue([]);

    expect((await runRefused()).content).toBe('replies:level_detail.empty');
  });

  it('answers unavailable when MEE6 cannot be read', async () => {
    fetchMee6Leaderboard.mockRejectedValue(new Error('403'));

    expect((await runRefused()).content).toBe('replies:level_detail.unavailable');
  });

  it('answers failed with a trace id on an unexpected error', async () => {
    // A malformed board throws after the read succeeded.
    fetchMee6Leaderboard.mockResolvedValue(null);

    expect((await run()).content).toMatch(/^replies:level_detail\.failed:\{"traceId":"\w+"\}$/u);
  });
});

describe('/level detail member', () => {
  it('shows the card with the server avatar, ignoring rank', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(25));

    const reply = await run({
      rank: 1,
      member: {
        id: 'id7',
        member: { displayName: 'Seven', displayAvatarURL: () => 'https://cdn.example/server.png' },
      },
    });

    const view = viewOf(reply);
    const body = texts(view).join('\n');
    expect(body).toContain('## replies:level_detail.card_title:{"name":"Seven"}');
    expect(ofType(view, ComponentType.Thumbnail)[0]?.media?.url).toBe(
      'https://cdn.example/server.png',
    );
    expect(body).toContain('**replies:level_detail.card_rank**: #7');
    expect(body).toContain('**replies:level_detail.card_progress:{"level":6}**');
    expect(buttonsOf(reply)).toEqual([]);
    expect(reply.allowedMentions).toEqual({ parse: [] });
  });

  it('falls back to the user profile for an uncached member', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(3));

    const view = viewOf(await run({ member: { id: 'id2' } }));

    expect(texts(view).join('\n')).toContain(
      '## replies:level_detail.card_title:{"name":"global"}',
    );
    expect(ofType(view, ComponentType.Thumbnail)[0]?.media?.url).toBe(
      'https://cdn.example/user.png',
    );
  });

  it('answers not_ranked without pinging the member', async () => {
    fetchMee6Leaderboard.mockResolvedValue(board(3));

    const reply = await runRefused({ member: { id: 'absent' } });

    expect(reply.content).toBe('replies:level_detail.not_ranked:{"member":"<@absent>"}');
    expect(reply.allowedMentions).toEqual({ parse: [] });
  });
});
