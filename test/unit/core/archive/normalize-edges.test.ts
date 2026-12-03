import { describe, expect, it } from 'vitest';
import {
  fillSnapshot,
  isStaleObservation,
  mergeSnapshot,
  normalizeMessage,
  snowflakeTimestamp,
} from '../../../../src/core/archive/normalize';
import type { ArchiveMessage, ArchiveSnapshot } from '../../../../src/core/archive/types';

const context = { observedAt: 1_700_000_000_000 };
const minimal = { id: '3', channel_id: '2' };
const stored = (overrides: Partial<ArchiveMessage> = {}): ArchiveMessage => ({
  _id: '3',
  schemaVersion: 3,
  channelId: '2',
  createdTimestamp: 1,
  observedAt: 10,
  ...overrides,
});

describe('normalizeMessage input handling', () => {
  it('rejects a message id that is not a snowflake string', () => {
    expect(() => normalizeMessage({ id: 3, channel_id: '2' }, context)).toThrow(
      'Message id must be a snowflake string',
    );
    expect(() => normalizeMessage({ id: 'abc', channel_id: '2' }, context)).toThrow(
      'Message id must be a snowflake string',
    );
  });

  it('takes the channel from the context only when the payload omits it', () => {
    expect(normalizeMessage({ id: '3' }, { ...context, channelId: '9' }).channelId).toBe('9');
    expect(
      normalizeMessage({ id: '3', channel_id: '2' }, { ...context, channelId: '9' }).channelId,
    ).toBe('2');
    expect(() => normalizeMessage({ id: '3' }, context)).toThrow('Message channel id is required');
  });

  it('accepts a numeric timestamp and falls back to the snowflake time for an unparsable one', () => {
    expect(normalizeMessage({ ...minimal, timestamp: 1_234 }, context).createdTimestamp).toBe(
      1_234,
    );
    const fallback = snowflakeTimestamp('3');
    expect(
      normalizeMessage({ ...minimal, timestamp: 'not a date' }, context).createdTimestamp,
    ).toBe(fallback);
    expect(normalizeMessage({ ...minimal, timestamp: true }, context).createdTimestamp).toBe(
      fallback,
    );
    expect(normalizeMessage({ ...minimal, edited_timestamp: 5_000 }, context).editedTimestamp).toBe(
      5_000,
    );
  });

  it('omits a thread without any usable field and keeps one that has them', () => {
    expect(normalizeMessage({ ...minimal, thread: {} }, context)).not.toHaveProperty('thread');
    expect(
      normalizeMessage({ ...minimal, thread: { id: '7', name: 'talk', type: 11 } }, context).thread,
    ).toEqual({ id: '7', name: 'talk', type: 11 });
  });

  it('records only the mention groups the payload carries', () => {
    const usersOnly = normalizeMessage({ ...minimal, mentions: [{ id: '5' }, {}] }, context);
    expect(usersOnly.mentions).toEqual({ users: ['5'] });
    const rolesAndEveryone = normalizeMessage(
      { ...minimal, mention_roles: ['8', 9], mention_everyone: 'yes' },
      context,
    );
    expect(rolesAndEveryone.mentions).toEqual({ roles: ['8'], everyone: false });
    expect(normalizeMessage(minimal, context)).not.toHaveProperty('mentions');
  });

  it('keeps an explicit null poll and a poll without question or answer ids', () => {
    expect(normalizeMessage({ ...minimal, poll: null }, context).poll).toBeNull();
    const bare = normalizeMessage({ ...minimal, poll: { expiry: 9_000 } }, context).poll;
    expect(bare).toEqual({ expiresTimestamp: 9_000 });
    const poll = normalizeMessage(
      {
        ...minimal,
        poll: {
          question: { text: 'q' },
          answers: [
            { poll_media: { text: 'no id' } },
            { answer_id: 2, poll_media: { text: 'yes', emoji: null } },
            { answer_id: 3, poll_media: { text: 'no', emoji: { name: 'x' } } },
          ],
          results: { is_finalized: true, answer_counts: [{ id: 2, count: 4 }] },
        },
      },
      context,
    ).poll;
    expect(poll).toEqual({
      question: { text: 'q' },
      answers: [
        { text: 'no id' },
        { id: 2, text: 'yes', voteCount: 4 },
        { id: 3, text: 'no', emoji: { name: 'x' } },
      ],
      resultsFinalized: true,
    });
  });

  it('keeps display fields of components and cuts trees deeper than the limit', () => {
    const nested = (depth: number): Record<string, unknown> =>
      depth === 0
        ? { type: 10, content: 'leaf' }
        : { type: 1, label: `level ${depth}`, components: [nested(depth - 1)] };
    const result = normalizeMessage(
      {
        ...minimal,
        components: [
          {
            type: 3,
            custom_id: 'secret',
            emoji: { name: 'a' },
            options: [{ label: 'one', description: 'first', value: 'x' }, { value: 'y' }],
            items: [{ description: 'no media' }, { spoiler: true, media: { url: 'u' } }],
          },
          nested(12),
        ],
      },
      context,
    );
    const [select, deep] = result.components ?? [];
    expect(select).toEqual({
      type: 3,
      emoji: { name: 'a' },
      options: [{ label: 'one', description: 'first' }, {}],
      items: [{ description: 'no media' }, { spoiler: true, media: { url: 'u' } }],
    });
    let depth = 0;
    let cursor: { components?: unknown[] } | undefined = deep as { components?: unknown[] };
    while (cursor?.components !== undefined) {
      depth += 1;
      cursor = cursor.components[0] as { components?: unknown[] };
    }
    expect(depth).toBe(8);
  });
});

describe('mergeSnapshot and staleness for sparse documents', () => {
  const incoming = (overrides: Partial<ArchiveSnapshot> = {}): ArchiveSnapshot => ({
    _id: '3',
    schemaVersion: 3,
    channelId: '2',
    createdTimestamp: 1,
    observedAt: 20,
    ...overrides,
  });

  it('treats a document without an observation time as older than any observation', () => {
    const { observedAt: _omitted, ...sparse } = stored();
    expect(isStaleObservation(sparse, incoming({ observedAt: 0 }))).toBe(false);
    expect(isStaleObservation(stored({ observedAt: 5 }), incoming({ observedAt: 4 }))).toBe(true);
  });

  it('stamps the history entry with the observation time when the old version had none', () => {
    const { observedAt: _omitted, ...sparse } = stored({ content: 'v1', editedTimestamp: null });
    const merged = mergeSnapshot(sparse, incoming({ content: 'v2', editedTimestamp: 7 }));
    expect(merged.editHistory).toEqual([{ editedTimestamp: null, observedAt: 20, content: 'v1' }]);
    expect(merged.observedAt).toBe(20);
  });

  it('drops reaction backup metadata together with excluded reactions', () => {
    const merged = mergeSnapshot(
      stored({
        reactions: [{ emoji: { name: 'a' }, count: 1 }],
        reactionsFreshAt: 5,
        reactionsStaleAt: 6,
        reactionGenerations: { 'a:0': { generation: 'g', observedAt: 1, complete: true } },
      }),
      incoming({ excludedFields: ['reactions'] }),
    );
    expect(merged).not.toHaveProperty('reactions');
    expect(merged).not.toHaveProperty('reactionsFreshAt');
    expect(merged).not.toHaveProperty('reactionsStaleAt');
    expect(merged).not.toHaveProperty('reactionGenerations');
    expect(merged.excludedFields).toEqual(['reactions']);
  });
});

describe('fillSnapshot respects what the stored document already decided', () => {
  const observed = (overrides: Partial<ArchiveSnapshot> = {}): ArchiveSnapshot => ({
    _id: '3',
    schemaVersion: 3,
    channelId: '2',
    createdTimestamp: 1,
    observedAt: 1,
    ...overrides,
  });

  it('fills mentions, reference, poll and policy the document lacks', () => {
    const filled = fillSnapshot(
      stored(),
      observed({
        mentions: { users: ['5'] },
        reference: { messageId: '2' },
        poll: { question: { text: 'q' } },
        policy: { version: '1', reason: 'human' },
      }),
    );
    expect(filled).toMatchObject({
      mentions: { users: ['5'] },
      reference: { messageId: '2' },
      poll: { question: { text: 'q' } },
      policy: { version: '1' },
    });
  });

  it('never refills a field the document excluded, nor overwrites a stored one', () => {
    const existing = stored({
      excludedFields: ['mentions', 'reference', 'poll', 'content'],
      poll: null,
      reference: { messageId: '1' },
    });
    const result = fillSnapshot(
      existing,
      observed({
        content: 'late',
        mentions: { users: ['5'] },
        reference: { messageId: '2' },
        poll: { question: { text: 'q' } },
        editedTimestamp: 3,
      }),
    );
    expect(result).toMatchObject({ editedTimestamp: 3, poll: null, reference: { messageId: '1' } });
    expect(result).not.toHaveProperty('content');
    expect(result).not.toHaveProperty('mentions');
  });

  it('adopts the exclusions of an observation only when the document has none', () => {
    const adopted = fillSnapshot(
      stored({ content: 'old' }),
      observed({ excludedFields: ['content'] }),
    );
    expect(adopted?.excludedFields).toEqual(['content']);
    expect(adopted).not.toHaveProperty('content');
    expect(
      fillSnapshot(
        stored({ excludedFields: ['embeds'] }),
        observed({ excludedFields: ['content'] }),
      ),
    ).toBeUndefined();
  });
});
