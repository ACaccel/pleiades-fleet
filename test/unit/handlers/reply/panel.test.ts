/**
 * The private `/reply list` panel: the command opens it on the first page,
 * its type menu switches between all, keyword and random entries, and its
 * buttons page, ask, delete and cancel in place. Delete buttons
 * appear only beside entries the viewer may remove, and a confirmed
 * deletion rechecks that authority against the stored entry.
 */
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';

import ListReply from '../../../../src/handlers/commands/reply/actions/list';
import reply_panel from '../../../../src/handlers/buttons/reply_panel';
import reply_panel_filter from '../../../../src/handlers/select-menus/reply_panel_filter';
import {
  decodeFilter,
  decodePanelId,
  encodeFilter,
  encodePanelId,
  isKeywordFilter,
} from '../../../../src/handlers/commands/reply/shared/panel-state';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildAutocompleteInteraction,
  buildButtonInteraction,
  buildChatInputInteraction,
  buildStringSelectInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { cardButtonIds, cardText } from '../../../fixtures/discord/v2-card';
import {
  buildReplyStore,
  keywordEntry,
  randomEntry,
  type Failure,
  type StoredReply,
} from './store-fake';

const setup = (rows: readonly StoredReply[], fail?: Failure) => {
  const { store, reply } = buildReplyStore(rows, fail);
  const { bot } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    isAdmin: (id: string) => id === 'admin',
    getRepos: (id: string) => (id === 'g-1' ? { reply } : undefined),
  });
  return { bot, store };
};

const open = async (
  rows: readonly StoredReply[],
  options: Record<string, string> = {},
  who: { userId?: string; permissions?: readonly bigint[] } = {},
) => {
  const { bot, store } = setup(rows);
  const sink = newInteractionSink();
  await new ListReply().execute(
    buildChatInputInteraction({
      sink,
      options,
      userId: who.userId ?? 'author',
      ...(who.permissions === undefined ? {} : { memberPermissions: who.permissions }),
    }),
    bot,
  );
  const body = sink.editReplies[0] as { components: unknown[]; flags?: number };
  return {
    sink,
    store,
    body,
    text: cardText(body.components),
    ids: cardButtonIds(body.components),
  };
};

const press = async (
  rows: readonly StoredReply[],
  customId: string,
  who: { userId?: string; opener?: string; permissions?: readonly bigint[]; fail?: Failure } = {},
) => {
  const { bot, store } = setup(rows, who.fail);
  const sink = newInteractionSink();
  await new reply_panel().execute(
    buildButtonInteraction({
      customId,
      sink,
      userId: who.userId ?? 'author',
      ...(who.permissions === undefined ? {} : { memberPermissions: who.permissions }),
      message: buildMessage({ interactionMetadata: { user: { id: who.opener ?? 'author' } } }),
    }),
    bot,
  );
  const body = sink.editReplies[0] as { components: unknown[] } | undefined;
  return {
    sink,
    store,
    text: body === undefined ? '' : cardText(body.components),
    ids: body === undefined ? [] : cardButtonIds(body.components),
  };
};

const choose = async (
  rows: readonly StoredReply[],
  value: string,
  who: { userId?: string; opener?: string; fail?: Failure } = {},
) => {
  const { bot } = setup(rows, who.fail);
  const sink = newInteractionSink();
  await new reply_panel_filter().execute(
    buildStringSelectInteraction({
      customId: 'reply_panel_filter',
      values: [value],
      sink,
      userId: who.userId ?? 'author',
      message: buildMessage({ interactionMetadata: { user: { id: who.opener ?? 'author' } } }),
    }),
    bot,
  );
  const body = sink.editReplies[0] as { components: unknown[] } | undefined;
  return { sink, text: body === undefined ? '' : cardText(body.components), body };
};

/** The type menu's options as `[value, default]` pairs. */
const menuOptions = (components: readonly unknown[]): [string, boolean][] => {
  const json = JSON.stringify(components.map((c) => (c as { toJSON: () => unknown }).toJSON()));
  const menu = JSON.parse(json)[0].components.find(
    (c: { type: number }) => c.type === ComponentType.ActionRow,
  ).components[0] as { custom_id: string; options: { value: string; default?: boolean }[] };
  expect(menu.custom_id).toBe('reply_panel_filter');
  return menu.options.map((o) => [o.value, o.default === true]);
};

const own = keywordEntry('hi', 'hello there', 'author', 3);
const theirs = keywordEntry('hi', 'not mine', 'someone', 2);
const random = randomEntry('surprise', 'someone', 1);

describe('/reply list', () => {
  it('opens privately with type, creator and creation time, newest first', async () => {
    const { sink, body, text } = await open([random, theirs, own]);

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect((body.flags ?? 0) & MessageFlags.IsComponentsV2).toBeTruthy();
    expect(text).toContain('"count":3');
    expect(text.indexOf('hello there')).toBeLessThan(text.indexOf('not mine'));
    expect(text).toContain('replies:reply_panel.entry_random');
    expect(text).toContain('"creator":"<@someone>"');
    expect(text).toMatch(/"created":"<t:\d+:R>"/u);
  });

  it('offers Delete only beside the viewer’s own entries', async () => {
    const { ids } = await open([theirs, own]);

    expect(ids).toEqual([
      encodePanelId({ filter: 'all', page: 0, op: 'd', target: own._id.toString() }),
    ]);
  });

  it.each([
    ['a bot admin', { userId: 'admin' }],
    [
      'a member with Manage Messages',
      { userId: 'mod', permissions: [PermissionFlagsBits.ManageMessages] },
    ],
  ])('offers %s every entry', async (_label, who) => {
    const { ids } = await open([theirs, own, random], {}, who);

    expect(ids).toHaveLength(3);
  });

  it('narrows to one keyword and adds it to the type menu, preselected', async () => {
    const keyword = await open([random, theirs, own, keywordEntry('bye', 'see you')], {
      keyword: 'hi',
    });
    expect(keyword.text).toContain('"count":2');
    expect(keyword.text).not.toContain('see you');
    expect(menuOptions(keyword.body.components)).toEqual([
      ['all', false],
      ['keyword', false],
      ['random', false],
      [encodeFilter({ type: 'keyword', input: 'hi' }), true],
    ]);
  });

  it('opens on every entry with the type menu set to all', async () => {
    const { body } = await open([random, own]);
    expect(menuOptions(body.components)).toEqual([
      ['all', true],
      ['keyword', false],
      ['random', false],
    ]);
  });

  it('pages eight entries at a time with in-place controls', async () => {
    const many = Array.from({ length: 10 }, (_, i) =>
      keywordEntry(`k${String(i)}`, `r${String(i)}`, 'x', i),
    );
    const { ids } = await open(many);

    expect(ids.filter((id) => decodePanelId(id ?? '')?.op === 'p')).toEqual([
      encodePanelId({ filter: 'all', page: 0, op: 'p', target: '-' }),
      encodePanelId({ filter: 'all', page: -1, op: 'p', target: '-' }),
      encodePanelId({ filter: 'all', page: 1, op: 'p', target: '-' }),
    ]);
  });

  it('suggests matching keywords', async () => {
    const { bot } = setup([random, own, keywordEntry('hello', 'x'), keywordEntry('bye', 'y')]);
    const suggestions = await new ListReply().autocomplete(
      buildAutocompleteInteraction({ focused: 'H' }),
      bot,
    );

    expect(suggestions).toEqual([
      { name: 'hello', value: 'hello' },
      { name: 'hi', value: 'hi' },
    ]);
  });

  it.each<[string, { guildId?: string | null }, Failure | undefined]>([
    ['outside a server', { guildId: null }, undefined],
    ['in a server without a reply store', { guildId: 'other' }, undefined],
    ['when the keywords cannot be read', {}, 'find'],
  ])('suggests nothing %s', async (_name, input, fail) => {
    const { bot } = setup([keywordEntry('hello', 'x')], fail);
    expect(
      await new ListReply().autocomplete(
        buildAutocompleteInteraction({ guildId: 'g-1', ...input }),
        bot,
      ),
    ).toEqual([]);
  });

  it('leaves out keywords longer than a choice may be', async () => {
    const { bot } = setup([keywordEntry('x'.repeat(101), 'long'), keywordEntry('short', 'ok')]);
    const suggestions = await new ListReply().autocomplete(
      buildAutocompleteInteraction({ guildId: 'g-1' }),
      bot,
    );
    expect(suggestions).toEqual([{ name: 'short', value: 'short' }]);
  });

  it('reports a store failure with a trace id', async () => {
    const { bot } = setup([own], 'find');
    const sink = newInteractionSink();
    await new ListReply().execute(buildChatInputInteraction({ sink }), bot);

    expect(sink.editReplies[0]?.content).toMatch(/^replies:reply_panel\.failed:/u);
  });
});

describe('reply_panel buttons', () => {
  const id = (op: 'p' | 'd' | 'y' | 'n', target: string, page = 0, filter = 'all') =>
    encodePanelId({ filter, page, op, target });

  it('asks before deleting, inline', async () => {
    const { text, ids, store } = await press([own], id('d', own._id.toString()));

    expect(text).toContain('replies:reply_panel.confirm_question');
    expect(ids).toEqual([id('y', own._id.toString()), id('n', own._id.toString())]);
    expect(store).toHaveLength(1);
  });

  it('deletes on confirmation and re-renders in place', async () => {
    const { sink, text, store } = await press([own, theirs], id('y', own._id.toString()));

    expect(sink.deferUpdates).toHaveLength(1);
    expect(store).toEqual([theirs]);
    expect(text).toContain('replies:reply_panel.notice_deleted');
    expect(text).not.toContain('hello there');
  });

  it('keeps the entry on cancel', async () => {
    const { store, ids } = await press([own], id('n', own._id.toString()));

    expect(store).toHaveLength(1);
    expect(ids).toEqual([id('d', own._id.toString())]);
  });

  it('rechecks authority before deleting someone else’s entry', async () => {
    const { store, text } = await press([theirs], id('y', theirs._id.toString()));

    expect(store).toHaveLength(1);
    expect(text).toContain('replies:reply_panel.notice_forbidden');
  });

  it('says when the entry is already gone', async () => {
    const { text } = await press([theirs], id('y', own._id.toString()));

    expect(text).toContain('replies:reply_panel.notice_gone');
  });

  it('keeps a keyword filter across presses and notices when it empties', async () => {
    const filter = encodeFilter({ type: 'keyword', input: 'hi' });
    const kept = await press([own, keywordEntry('bye', 'see you')], id('p', '-', 0, filter));
    expect(kept.text).toContain('"count":1');

    const emptied = await press([own], id('y', own._id.toString(), 0, filter));
    expect(emptied.text).toContain('replies:reply_panel.notice_deleted');
    expect(emptied.text).toContain('"count":0');

    const gone = await press([keywordEntry('bye', 'x')], id('p', '-', 0, filter));
    expect(gone.text).toContain('replies:reply_panel.notice_filter_gone');
  });

  it('lands on the last page when the list shrank', async () => {
    const { text } = await press([own], id('p', '-', 3));

    expect(text).toContain('"page":1,"pages":1');
    expect(text).toContain('hello there');
  });

  it.each([
    ['a malformed id', 'reply_panel|all|0|z|-', {}, 'stale'],
    ['someone else’s panel', id('p', '-'), { userId: 'intruder' }, 'not_yours'],
  ])('refuses %s privately', async (_label, customId, who, key) => {
    const { sink } = await press([own], customId, who);

    expect(sink.replies).toEqual([
      {
        content: `replies:reply_panel.${key}`,
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      },
    ]);
    expect(sink.editReplies).toEqual([]);
  });

  it('reports a store failure privately without touching the panel', async () => {
    const { sink } = await press([own], id('y', own._id.toString()), { fail: 'delete' });

    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps[0]?.content).toMatch(/^replies:reply_panel\.failed:/u);
    expect(sink.followUps[0]?.flags).toBe(MessageFlags.Ephemeral);
  });

  it('renders within the Components V2 budget', async () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      keywordEntry(`k${String(i)}`, 'x'.repeat(2000), 'author', i),
    );
    const { bot } = setup([...many, own]);
    const sink = newInteractionSink();
    await new ListReply().execute(buildChatInputInteraction({ sink, userId: 'author' }), bot);
    const body = sink.editReplies[0] as { components: { toJSON: () => unknown }[] };
    const { countV2Components, v2TextLength } = await import('../../../../src/infra/discord/v2');

    expect(countV2Components(body.components)).toBeLessThanOrEqual(40);
    expect(v2TextLength(body.components)).toBeLessThanOrEqual(4000);
    expect(JSON.stringify(body.components.map((c) => c.toJSON()))).toContain(
      `"type":${String(ComponentType.Section)}`,
    );
  });
});

describe('reply_panel_filter menu', () => {
  it('switches to random replies on the first page', async () => {
    const { sink, text, body } = await choose([random, theirs, own], 'random');

    expect(sink.deferUpdates).toHaveLength(1);
    expect(text).toContain('"count":1');
    expect(text).toContain('surprise');
    expect(text).not.toContain('hello there');
    expect(menuOptions(body!.components)).toEqual([
      ['all', false],
      ['keyword', false],
      ['random', true],
    ]);
  });

  it('switches to keyword replies', async () => {
    const { text } = await choose([random, theirs, own], 'keyword');

    expect(text).toContain('"count":2');
    expect(text).not.toContain('surprise');
  });

  it('reports a store failure privately without touching the panel', async () => {
    const { sink } = await choose([own], 'random', { fail: 'find' });

    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps[0]?.content).toMatch(/^replies:reply_panel\.failed:/u);
    expect(sink.followUps[0]?.flags).toBe(MessageFlags.Ephemeral);
  });

  it.each([
    ['an unknown value', 'bogus', {}, 'stale'],
    ['someone else’s panel', 'random', { userId: 'intruder' }, 'not_yours'],
  ])('refuses %s privately', async (_label, value, who, key) => {
    const { sink } = await choose([own], value, who);

    expect(sink.replies).toEqual([
      {
        content: `replies:reply_panel.${key}`,
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      },
    ]);
    expect(sink.editReplies).toEqual([]);
  });
});

describe('panel custom IDs', () => {
  it('encodes a keyword filter without text as the bare keyword filter', () => {
    expect(encodeFilter({ type: 'keyword' })).toBe('keyword');
    expect(encodeFilter({ type: 'random' })).toBe('random');
    expect(encodeFilter({})).toBe('all');
  });

  it('resolves a keyword filter back through the keywords that exist', () => {
    const encoded = encodeFilter({ type: 'keyword', input: 'hello' });
    expect(decodeFilter(encoded, ['bye', 'hello'])).toEqual({ type: 'keyword', input: 'hello' });
    expect(decodeFilter(encoded, ['bye'])).toBe('gone');
    expect(decodeFilter('all', [])).toEqual({});
    expect(decodeFilter('random', [])).toEqual({ type: 'random' });
    expect(decodeFilter('keyword', [])).toEqual({ type: 'keyword' });
    expect(isKeywordFilter(encoded)).toBe(true);
    expect(isKeywordFilter('keyword')).toBe(false);
  });

  const target = '0123456789abcdef01234567';
  it.each([
    ['a foreign prefix', 'other|all|0|p|-'],
    ['too few parts', 'reply_panel|all|0'],
    ['an unknown filter', `reply_panel|bogus|0|p|-`],
    ['a page that is not a number', 'reply_panel|all|x|p|-'],
    ['a target that is not an id', 'reply_panel|all|0|d|zz'],
    ['an unknown operation', `reply_panel|all|0|z|${target}`],
    ['a deletion without a target', 'reply_panel|all|0|d|-'],
  ])('refuses %s', (_name, customId) => {
    expect(decodePanelId(customId)).toBeUndefined();
  });

  it('accepts a page press without a target and a delete press with one', () => {
    expect(decodePanelId('reply_panel|all|-2|p|-')).toEqual({
      filter: 'all',
      page: -2,
      op: 'p',
      target: '-',
    });
    expect(decodePanelId(`reply_panel|random|3|d|${target}`)).toMatchObject({ op: 'd', target });
  });
});
