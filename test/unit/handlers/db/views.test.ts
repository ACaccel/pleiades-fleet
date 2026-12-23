/**
 * Pins what the `/db` panels render: the list page (header with filter and
 * sort, one section per row with Details, in-place paging), the schema view,
 * a single document and the stats view, including when text moves into an
 * attachment. Every reply is one V2 container within Discord's limits.
 */
import { ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { PAGE_SIZE } from '../../../../src/application/db-inspect/service';
import { bindTranslator } from '../../../../src/core/i18n';
import { buildDocumentReply } from '../../../../src/handlers/commands/db/shared/document-view';
import { buildListReply } from '../../../../src/handlers/commands/db/shared/list-view';
import { buildSchemaReply } from '../../../../src/handlers/commands/db/shared/schema-view';
import { buildStatsReply } from '../../../../src/handlers/commands/db/shared/stats-view';
import type { DbReply } from '../../../../src/handlers/commands/db/shared/text';
import { echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';
import {
  expectV2Payload,
  ofType,
  texts,
  type ComponentJson,
} from '../../../fixtures/discord/v2-card';
import { description, documentView, field, queryPage } from './fixtures';

const t = bindTranslator(echoTranslatorWithParams());
const GUILD = 'Guild One (1)';
const GUILD_LINE = `replies:db_inspect.guild:${JSON.stringify({ guild: GUILD })}`;
const params = (key: string, values: Record<string, string | number>) =>
  `${key}:${JSON.stringify(values)}`;

const attachmentName = (file: unknown) => (file as { name: string }).name;
const attachmentText = (file: unknown) =>
  ((file as { attachment: Buffer }).attachment as Buffer).toString('utf8');

type ButtonJson = ComponentJson & { custom_id?: string; disabled?: boolean };

/** Asserts the V2 edit body and returns the single container's JSON. */
const containerOf = (reply: DbReply): ComponentJson => {
  expect(reply).toMatchObject({
    content: '',
    embeds: [],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
  const { content: _content, embeds: _embeds, ...message } = reply;
  const [container, ...rest] = expectV2Payload(message);
  expect(rest).toEqual([]);
  expect(container?.type).toBe(ComponentType.Container);
  return container!;
};
const textOf = (reply: DbReply): string[] => texts([containerOf(reply)]);
const buttonsOf = (reply: DbReply): ButtonJson[] =>
  ofType([containerOf(reply)], ComponentType.Button) as ButtonJson[];
const fileUrls = (reply: DbReply): (string | undefined)[] =>
  ofType([containerOf(reply)], ComponentType.File).map(
    (file) => (file as { file?: { url: string } }).file?.url,
  );

describe('list view', () => {
  it('shows a header with the sort and one section per document with Details', () => {
    const reply = buildListReply(queryPage({ token: 'tok9' }), GUILD, t);
    const container = containerOf(reply);
    expect(reply.files).toEqual([]);
    expect(container.accent_color).toBe(EMBED_COLORS.info);
    const [top, ...rows] = textOf(reply);
    expect(top).toBe(
      [
        `## ${params('replies:db_inspect.list.title', { collection: 'bugtickets' })}`,
        GUILD_LINE,
        params('replies:db_inspect.list.sort', { sort: '_id replies:db_inspect.sort.desc' }),
        `-# ${params('replies:db_inspect.list.page_info', { page: 1, pages: 1, total: '2' })}`,
      ].join('\n'),
    );
    expect(rows).toEqual(['`1.` `aaa` First bug · open', '`2.` `bbb` Second bug · closed']);
    const sections = ofType([container], ComponentType.Section);
    expect(sections.map((section) => section.accessory)).toEqual([
      expect.objectContaining({
        custom_id: 'db_view|tok9|0',
        label: 'replies:db_inspect.list.detail',
        style: ButtonStyle.Secondary,
      }),
      expect.objectContaining({ custom_id: 'db_view|tok9|1' }),
    ]);
  });

  it('describes the filter, labelling substring as contains', () => {
    const page = queryPage({
      condition: { field: 'title', operator: 'substring', value: '*bug*' },
    });
    expect(textOf(buildListReply(page, GUILD, t))[0]).toContain(
      params('replies:db_inspect.list.filter', {
        field: 'title',
        operator: 'replies:db_inspect.operators.contains',
        value: '\\*bug\\*',
      }),
    );
  });

  it('prints Date and ObjectId filter values as plain text', () => {
    const dated = queryPage({
      condition: { field: 'at', operator: 'gt', value: new Date(0) },
    });
    const byId = queryPage({
      condition: { field: '_id', operator: 'eq', value: { objectId: '65a1b2c3d4e5f60718293a4b' } },
    });
    expect(textOf(buildListReply(dated, GUILD, t))[0]).toContain('1970-01-01T00:00:00.000Z');
    expect(textOf(buildListReply(byId, GUILD, t))[0]).toContain('65a1b2c3d4e5f60718293a4b');
  });

  it('warns when the filter field has no index', () => {
    const top = (flag: boolean) =>
      textOf(buildListReply(queryPage({ unindexedFilter: flag }), GUILD, t))[0];
    expect(top(true)).toContain('-# replies:db_inspect.list.unindexed');
    expect(top(false)).not.toContain('replies:db_inspect.list.unindexed');
  });

  it('shows the empty state without Details or page buttons', () => {
    const reply = buildListReply(
      queryPage({ documents: [], total: { count: 0, capped: false } }),
      GUILD,
      t,
    );
    expect(textOf(reply)).toContain('replies:db_inspect.list.empty');
    expect(buttonsOf(reply)).toEqual([]);
  });

  it('offsets row numbers by the page and marks a capped total', () => {
    const page = queryPage({
      page: 2,
      pageCount: 5,
      total: { count: 10_000, capped: true },
    });
    const [top, first, second] = textOf(buildListReply(page, GUILD, t));
    expect(first).toContain('`21.` `aaa`');
    expect(second).toContain('`22.` `bbb`');
    expect(top).toContain(
      params('replies:db_inspect.list.page_info', {
        page: 3,
        pages: 5,
        total: params('replies:db_inspect.list.total_capped', { count: '10,000' }),
      }),
    );
  });

  it('truncates long IDs in rows', () => {
    const longId = 'z'.repeat(150);
    const reply = buildListReply(
      queryPage({ documents: [{ _id: longId, title: 'x', status: 'open' }] }),
      GUILD,
      t,
    );
    expect(textOf(reply)[1]).toContain(`\`${'z'.repeat(39)}…\``);
  });

  it('renders times in rows as Discord timestamps', () => {
    const ms = Date.UTC(2024, 0, 2, 3, 4);
    const page = queryPage({
      summaryFields: ['at'],
      fields: [field('at', { type: 'timestamp' })],
      documents: [{ _id: 'd1', at: ms }],
    });
    expect(textOf(buildListReply(page, GUILD, t))[1]).toContain(`<t:${ms / 1000}:f>`);
  });

  it('keeps a full page of long summaries within the V2 limits', () => {
    const documents = Array.from({ length: PAGE_SIZE }, (_, index) => ({
      _id: `id-${index}-${'q'.repeat(60)}`,
      title: 'w'.repeat(2000),
      status: 's'.repeat(2000),
    }));
    const reply = buildListReply(
      queryPage({
        documents,
        page: 3,
        pageCount: 9,
        summaryFields: ['title', 'status', '_id'],
        condition: { field: 'title', operator: 'substring', value: 'v'.repeat(500) },
        unindexedFilter: true,
      }),
      GUILD,
      t,
    );
    // containerOf asserts the component and text limits.
    expect(ofType([containerOf(reply)], ComponentType.Section)).toHaveLength(PAGE_SIZE);
    expect(buttonsOf(reply)).toHaveLength(PAGE_SIZE + 3);
  });

  describe('page buttons', () => {
    const pager = (page: number, pageCount: number) =>
      buttonsOf(buildListReply(queryPage({ page, pageCount, token: 'tk' }), GUILD, t)).filter(
        (button) => button.custom_id?.startsWith('db_page|'),
      );

    it('are absent when everything fits on one page', () => {
      expect(pager(0, 1)).toEqual([]);
    });

    it('disable the previous button on the first page and show the page counter', () => {
      const [previous, counter, next] = pager(0, 3);
      expect(previous).toMatchObject({ custom_id: 'db_page|tk|0', disabled: true, label: '◀' });
      expect(counter).toMatchObject({ disabled: true, label: '1 / 3' });
      expect(next).toMatchObject({ custom_id: 'db_page|tk|1', disabled: false, label: '▶' });
    });

    it('enable both buttons on a middle page', () => {
      const [previous, , next] = pager(1, 3);
      expect(previous).toMatchObject({ custom_id: 'db_page|tk|0', disabled: false });
      expect(next).toMatchObject({ custom_id: 'db_page|tk|2', disabled: false });
    });

    it('disable the next button on the last page', () => {
      const [previous, , next] = pager(2, 3);
      expect(previous).toMatchObject({ custom_id: 'db_page|tk|1', disabled: false });
      expect(next).toMatchObject({ custom_id: 'db_page|tk|2', disabled: true });
    });

    it('never share a custom ID, which Discord requires to be unique per message', () => {
      for (const [page, pageCount] of [
        [0, 2],
        [1, 2],
        [0, 3],
        [2, 3],
      ] as const) {
        const ids = buttonsOf(
          buildListReply(queryPage({ page, pageCount, token: 'tk' }), GUILD, t),
        ).map((button) => button.custom_id);
        expect(new Set(ids).size).toBe(ids.length);
      }
    });
  });
});

describe('schema view', () => {
  it('lists registered fields with their flags and the index keys', () => {
    const reply = buildSchemaReply(
      description({
        fields: [
          field('title'),
          field('number', { type: 'number', indexed: true }),
          field('status', { enumValues: ['open', 'closed'] }),
          field('user_id', { ref: 'user' }),
        ],
        indexes: [
          { name: 'a', keys: ['number'] },
          { name: 'b', keys: ['guild', 'status'] },
        ],
      }),
      GUILD,
      t,
    );
    const [title, body] = textOf(reply);
    expect(title).toBe(
      `## ${params('replies:db_inspect.schema.title', { collection: 'bugtickets' })}`,
    );
    expect(body).toBe(
      [
        GUILD_LINE,
        params('replies:db_inspect.schema.count', { count: '1,234' }),
        params('replies:db_inspect.schema.indexes', { indexes: 'number, guild+status' }),
        '',
        '`title` · string',
        '`number` · number · replies:db_inspect.indexed',
        '`status` · string · open | closed',
        '`user_id` · string · → user',
      ].join('\n'),
    );
    expect(reply.files).toEqual([]);
  });

  it('flags an unregistered collection with inferred fields and shows a dash for no indexes', () => {
    const reply = buildSchemaReply(
      description({ registered: false, inferred: true, indexes: [] }),
      GUILD,
      t,
    );
    const text = textOf(reply)[1] ?? '';
    expect(text).toContain('replies:db_inspect.schema.unregistered');
    expect(text).toContain('replies:db_inspect.schema.inferred');
    expect(text).toContain(params('replies:db_inspect.schema.indexes', { indexes: '—' }));
  });

  it('shows the newest document inline in the same container when it is short', () => {
    const reply = buildSchemaReply(description(), GUILD, t);
    expect(textOf(reply).slice(2)).toEqual([
      '### replies:db_inspect.schema.sample_title',
      '```json\n{\n  "_id": "aaa",\n  "title": "First bug"\n}\n```',
    ]);
    expect(reply.files).toEqual([]);
  });

  it('says so when the collection has no documents', () => {
    const { sample: _omitted, ...withoutSample } = description();
    expect(textOf(buildSchemaReply(withoutSample, GUILD, t)).at(-1)).toBe(
      'replies:db_inspect.schema.no_sample',
    );
  });

  it('attaches a long sample and shows it as a file in the container', () => {
    const big = { _id: 'aaa', body: 'x'.repeat(4000) };
    const reply = buildSchemaReply(description({ sample: big }), GUILD, t);
    expect(textOf(reply).at(-1)).toBe('replies:db_inspect.document.attached');
    expect(reply.files.map(attachmentName)).toEqual(['sample-bugtickets.json']);
    expect(JSON.parse(attachmentText(reply.files[0]))).toEqual(big);
    expect(fileUrls(reply)).toEqual(['attachment://sample-bugtickets.json']);
  });

  it('attaches the whole field list when the container shortens it', () => {
    const fields = Array.from({ length: 400 }, (_, i) => field(`field_number_${i}`));
    const reply = buildSchemaReply(description({ fields }), GUILD, t);

    expect(reply.files.map(attachmentName)).toEqual(['schema-bugtickets.txt']);
    const full = attachmentText(reply.files[0]);
    expect(full).toContain('`field_number_399` · string');
    const shown = textOf(reply)[1] ?? '';
    expect(shown).not.toContain('field_number_399');
    expect(shown).toMatch(/-# replies:db_inspect\.schema\.more_fields:\{"count":\d+\}$/);
    expect(fileUrls(reply)).toEqual(['attachment://schema-bugtickets.txt']);
  });

  it('adds both attachments when the schema text and the sample are long', () => {
    const fields = Array.from({ length: 400 }, (_, i) => field(`field_number_${i}`));
    const reply = buildSchemaReply(
      description({ fields, sample: { body: 'x'.repeat(4000) } }),
      GUILD,
      t,
    );
    expect(reply.files.map(attachmentName)).toEqual([
      'schema-bugtickets.txt',
      'sample-bugtickets.json',
    ]);
    expect(fileUrls(reply)).toHaveLength(2);
  });
});

describe('document view', () => {
  it('shows a short document as inline JSON with the guild as subtext', () => {
    const reply = buildDocumentReply(documentView(), GUILD, t);
    expect(reply.files).toEqual([]);
    expect(textOf(reply)).toEqual([
      `## ${params('replies:db\\_inspect.document.title', { collection: 'bugtickets', id: 'aaa' })}`,
      '```json\n{\n  "_id": "aaa",\n  "title": "First bug"\n}\n```',
      `-# ${GUILD}`,
    ]);
  });

  it('attaches a long document, points to it and shows it as a file', () => {
    const document = { _id: 'aaa', body: 'x'.repeat(4000) };
    const reply = buildDocumentReply(documentView({ document }), GUILD, t);

    expect(textOf(reply)[1]).toBe('replies:db_inspect.document.attached');
    expect(reply.files.map(attachmentName)).toEqual(['bugtickets-aaa.json']);
    expect(JSON.parse(attachmentText(reply.files[0]))).toEqual(document);
    expect(fileUrls(reply)).toEqual(['attachment://bugtickets-aaa.json']);
  });

  it('attaches JSON that would fit alone but not beside the names', () => {
    const names = new Map(
      Array.from({ length: 40 }, (_, index) => [String(index), 'n'.repeat(20)] as const),
    );
    const document = { _id: 'aaa', body: 'x'.repeat(3000) };
    const reply = buildDocumentReply(documentView({ document, names }), GUILD, t);
    expect(reply.files.map(attachmentName)).toEqual(['bugtickets-aaa.json']);
  });

  it('lists the Discord names a document refers to', () => {
    const names = new Map([
      ['111', '*Alice*'],
      ['222', 'general'],
    ]);
    expect(textOf(buildDocumentReply(documentView({ names }), GUILD, t))).toContain(
      '**replies:db_inspect.document.names**\n`111` \\*Alice\\*\n`222` general',
    );
  });

  describe('messages collection', () => {
    const createdTimestamp = 1_700_000_000_000;
    const message = {
      _id: 'm1',
      content: 'hello <@123>',
      createdTimestamp,
      channelId: 'c1',
      author: { id: 'u1', username: 'al_ice' },
    };
    const view = (extra: Record<string, unknown> = {}, names = new Map<string, string>()) =>
      documentView({ collection: 'messages', document: { ...message, ...extra }, names });
    const details = (reply: DbReply): string[] => (textOf(reply)[2] ?? '').split('\n');

    it('shows the content, then author, channel and time, without pinging', () => {
      const reply = buildDocumentReply(view({}, new Map([['c1', 'general']])), GUILD, t);
      expect(containerOf(reply).accent_color).toBe(EMBED_COLORS.info);
      const [, content, lines, names, footer] = textOf(reply);
      expect(content).toBe('hello <@123>');
      expect(lines).toBe(
        [
          '**replies:db_inspect.message.author** al\\_ice (u1)',
          '**replies:db_inspect.message.channel** <#c1> general',
          '**replies:db_inspect.message.time** <t:1700000000:f>',
        ].join('\n'),
      );
      expect(names).toBe('**replies:db_inspect.document.names**\n`c1` general');
      expect(footer).toBe(`-# ${GUILD}`);
    });

    it('always attaches the full JSON', () => {
      const reply = buildDocumentReply(view(), GUILD, t);
      expect(reply.files.map(attachmentName)).toEqual(['messages-m1.json']);
      expect(JSON.parse(attachmentText(reply.files[0])).content).toBe('hello <@123>');
      expect(fileUrls(reply)).toEqual(['attachment://messages-m1.json']);
    });

    it('shortens content that would exceed the V2 text limit', () => {
      const reply = buildDocumentReply(view({ content: 'y'.repeat(6000) }), GUILD, t);
      expect(textOf(reply)[1]?.endsWith('…')).toBe(true);
    });

    it('marks a deleted message with a neutral color and its deletion time', () => {
      const reply = buildDocumentReply(view({ deletedAt: createdTimestamp + 60_000 }), GUILD, t);
      expect(containerOf(reply).accent_color).toBe(EMBED_COLORS.neutral);
      expect(details(reply).at(-1)).toBe('**replies:db_inspect.message.deleted** <t:1700000060:f>');
    });

    it('lists the attachment URLs and skips malformed entries', () => {
      const reply = buildDocumentReply(
        view({ attachments: [{ url: 'https://cdn.test/a.png' }, null, { url: 5 }, 'x'] }),
        GUILD,
        t,
      );
      expect(details(reply).slice(-2)).toEqual([
        '**replies:db_inspect.message.attachments**',
        'https://cdn.test/a.png',
      ]);
    });

    it('falls back to dashes and the no-content text for a bare message', () => {
      const reply = buildDocumentReply(
        documentView({ collection: 'messages', document: { _id: 'm2', attachments: 'nope' } }),
        GUILD,
        t,
      );
      expect(textOf(reply)[1]).toBe('replies:db_inspect.message.no_content');
      expect(details(reply).map((line) => line.split('** ')[1])).toEqual(['—', '—', '—']);
    });

    it('shows an author without a name or without an ID, and a channel with no known name', () => {
      const onlyId = buildDocumentReply(view({ author: { id: 'u1' }, content: '' }), GUILD, t);
      expect(textOf(onlyId)[1]).toBe('replies:db_inspect.message.no_content');
      expect(details(onlyId).slice(0, 2)).toEqual([
        '**replies:db_inspect.message.author** (u1)',
        '**replies:db_inspect.message.channel** <#c1>',
      ]);
      const onlyName = buildDocumentReply(view({ author: { username: 'bob' } }), GUILD, t);
      expect(details(onlyName)[0]).toBe('**replies:db_inspect.message.author** bob');
    });
  });
});

describe('stats view', () => {
  const entry = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    count: 1500,
    size: 10,
    storageSize: 2048,
    indexCount: 2,
    indexSize: 1024,
    registered: true,
    ...extra,
  });

  it('lists each collection and totals storage plus index size', () => {
    const reply = buildStatsReply(
      [entry('bugtickets'), entry('old_stuff', { registered: false })],
      GUILD,
      t,
    );
    expect(reply.files).toEqual([]);
    expect(textOf(reply)).toEqual([
      [
        '## replies:db_inspect.stats.title',
        GUILD_LINE,
        params('replies:db_inspect.stats.total', { collections: 2, size: '6.0 KB' }),
      ].join('\n'),
      [
        params('replies:db_inspect.stats.line', {
          name: 'bugtickets',
          count: '1,500',
          size: '2.0 KB',
          indexes: 2,
        }),
        params('replies:db_inspect.stats.line', {
          name: 'old_stuff (replies:db_inspect.unregistered)',
          count: '1,500',
          size: '2.0 KB',
          indexes: 2,
        }),
      ].join('\n'),
    ]);
  });

  it('shows the empty state for a database without collections', () => {
    const [top, body] = textOf(buildStatsReply([], GUILD, t));
    expect(body).toBe('replies:db_inspect.stats.empty');
    expect(top).toContain(
      params('replies:db_inspect.stats.total', { collections: 0, size: '0 B' }),
    );
  });

  it('replaces collections beyond the text limit with an N more line', () => {
    const entries = Array.from({ length: 200 }, (_, index) => entry(`collection_${index}`));
    const body = textOf(buildStatsReply(entries, GUILD, t))[1] ?? '';
    expect(body).toMatch(/-# replies:db_inspect\.stats\.more:\{"count":\d+\}$/);
  });
});
