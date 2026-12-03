import { Routes } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { ARCHIVE_LIMITS } from '../../../src/core/archive/limits';
import {
  ArchiveReactionRefreshError,
  fetchReactionMemberships,
} from '../../../src/plugins/message-backup/flow/reactions';

const ids = (from: number, count: number): { id: string }[] =>
  Array.from({ length: count }, (_, i) => ({ id: String(from + i) }));

interface FetchInput {
  readonly pages?: Record<string, unknown>[] | unknown[];
  readonly streams?: Parameters<typeof fetchReactionMemberships>[0]['streams'];
  readonly isCurrent?: () => boolean;
  readonly signal?: AbortSignal;
  readonly request?: Parameters<typeof fetchReactionMemberships>[0]['request'];
  readonly evidenceScope?: string;
  readonly read?: (route: string, options: { query: URLSearchParams }) => Promise<unknown>;
}

const run = async (input: FetchInput = {}) => {
  const queue = [...(input.pages ?? [[]])];
  const get = vi.fn(async (route: string, options?: unknown) =>
    input.read !== undefined
      ? input.read(route, options as { query: URLSearchParams })
      : (queue.shift() ?? []),
  );
  const staged: { emoji: string; kind: string; page: number; userIds: string[] }[] = [];
  const results = await fetchReactionMemberships({
    rest: { get } as never,
    channelId: 'c1',
    messageId: 'm1',
    streams: input.streams ?? [{ emoji: 'x', kinds: ['normal'] }],
    stage: async (page) => {
      staged.push({ ...page });
    },
    isCurrent: input.isCurrent ?? (() => true),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.request === undefined ? {} : { request: input.request }),
    ...(input.evidenceScope === undefined ? {} : { evidenceScope: input.evidenceScope }),
  });
  return { results, staged, get };
};

describe('fetchReactionMemberships paging', () => {
  it('reads pages of a hundred until a short page, continuing after the last user id', async () => {
    const { results, staged, get } = await run({ pages: [ids(1, 100), ids(101, 7)] });
    expect(results).toEqual([{ emoji: 'x', kind: 'normal', users: 107, complete: true }]);
    expect(staged.map((page) => [page.page, page.userIds.length])).toEqual([
      [0, 100],
      [1, 7],
    ]);
    const queries = get.mock.calls.map((call) =>
      (call[1] as { query: URLSearchParams }).query.toString(),
    );
    expect(queries).toEqual(['limit=100&type=0', 'limit=100&type=0&after=100']);
    expect(get.mock.calls[0]![0]).toBe(Routes.channelMessageReaction('c1', 'm1', 'x'));
  });

  it('reads normal and burst reactions of one emoji as separate streams and encodes the emoji', async () => {
    const { results, get } = await run({
      streams: [{ emoji: '😀', kinds: ['normal', 'burst'] }],
      pages: [ids(1, 2), ids(5, 1)],
    });
    expect(results.map((result) => [result.kind, result.users, result.complete])).toEqual([
      ['normal', 2, true],
      ['burst', 1, true],
    ]);
    expect(get.mock.calls[0]![0]).toBe(
      Routes.channelMessageReaction('c1', 'm1', encodeURIComponent('😀')),
    );
    expect((get.mock.calls[1]![1] as { query: URLSearchParams }).query.get('type')).toBe('1');
  });

  it('stages sorted unique ids, comparing them as big numbers', async () => {
    const { staged, results } = await run({
      pages: [[{ id: '9007199254740993' }, { id: '9007199254740992' }, { id: '9007199254740993' }]],
    });
    expect(staged[0]!.userIds).toEqual(['9007199254740992', '9007199254740993']);
    expect(results[0]).toMatchObject({ users: 2, complete: true });
  });

  it('reports an empty stream without a request and an empty first page as zero users', async () => {
    const { results, get } = await run({
      streams: [
        { emoji: 'a', kinds: ['normal', 'burst'], emptyKinds: ['burst'] },
        { emoji: 'b', kinds: ['normal'] },
      ],
      pages: [[], []],
    });
    expect(results.map((result) => [result.emoji, result.kind, result.users])).toEqual([
      ['a', 'normal', 0],
      ['a', 'burst', 0],
      ['b', 'normal', 0],
    ]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('routes requests through the scheduler under a key that names the message, emoji and scope', async () => {
    const keys: string[] = [];
    const request = async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
      keys.push(key);
      return operation();
    };
    await run({ pages: [ids(1, 1)], request, evidenceScope: 'evidence-7' });
    expect(keys).toEqual(['reaction:c1:m1:x:normal::evidence-7']);
  });
});

describe('fetchReactionMemberships failures', () => {
  const only = (results: Awaited<ReturnType<typeof run>>['results']) => results[0]!;

  it.each([
    ['a non-list answer', { pages: [{ not: 'a list' }] }, 'invalid-reaction-page'],
    ['more than a hundred users', { pages: [ids(1, 101)] }, 'invalid-reaction-page'],
    ['a user without an id', { pages: [[{ name: 'x' }]] }, 'invalid-reaction-user-id'],
    ['a user id that is not numeric', { pages: [[{ id: 'abc' }]] }, 'invalid-reaction-user-id'],
    [
      'a page that repeats the cursor',
      { pages: [ids(1, 100), ids(1, 100)] },
      'reaction-cursor-stalled',
    ],
  ])('marks the stream incomplete for %s', async (_name, input, reason) => {
    const { results } = await run(input);
    expect(only(results)).toMatchObject({ complete: false, reason: `Error: ${reason}` });
  });

  it('keeps the count of users staged before a later page failed', async () => {
    const { results, staged } = await run({ pages: [ids(1, 100), { broken: true }] });
    expect(staged).toHaveLength(1);
    expect(only(results)).toMatchObject({ users: 100, complete: false });
  });

  it('marks a page larger than the batch limit as too large', async () => {
    const huge = Array.from({ length: 100 }, (_, i) => ({
      id: String(i + 1),
      pad: 'x'.repeat(Math.ceil(ARCHIVE_LIMITS.batchBytes / 100) + 10),
    }));
    const { results } = await run({ pages: [huge] });
    expect(only(results)).toMatchObject({
      complete: false,
      reason: 'Error: reaction-page-too-large',
    });
  });

  it('grows its reservation for a page larger than the default reservation', async () => {
    const big = Array.from({ length: 100 }, (_, i) => ({
      id: String(i + 1),
      pad: 'x'.repeat(Math.ceil(ARCHIVE_LIMITS.reactionPageBytes / 100) + 20),
    }));
    const { results, staged } = await run({ pages: [big] });
    expect(only(results)).toMatchObject({ complete: true, users: 100 });
    expect(staged).toHaveLength(1);
  });

  it('records the thrown value of a failed read for classification', async () => {
    const failure = Object.assign(new Error('Missing Access'), { code: 50001 });
    const { results } = await run({ read: async () => Promise.reject(failure) });
    expect(only(results)).toMatchObject({ complete: false, error: failure });
  });

  it('refuses to start when the message already changed', async () => {
    const { results, get } = await run({ isCurrent: () => false });
    expect(get).not.toHaveBeenCalled();
    expect(only(results)).toMatchObject({
      complete: false,
      reason: 'reaction-changed-during-fetch',
    });
  });

  it('refuses to start once cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { results, get } = await run({ signal: controller.signal });
    expect(get).not.toHaveBeenCalled();
    expect(only(results).complete).toBe(false);
  });

  it('stops when the message changes between pages and does not stage the stale page', async () => {
    let current = true;
    let reads = 0;
    const { results, staged } = await run({
      isCurrent: () => current,
      read: async () => {
        reads += 1;
        // The second read finds the message changed while the page was in flight.
        if (reads === 2) current = false;
        return ids(reads === 1 ? 1 : 101, 100);
      },
    });
    expect(staged.map((page) => page.page)).toEqual([0]);
    expect(only(results)).toMatchObject({
      users: 100,
      complete: false,
      reason: 'reaction-changed-during-fetch',
    });
  });

  it('cancels a read that starts after the signal aborted mid-fetch', async () => {
    const controller = new AbortController();
    const { results } = await run({
      signal: controller.signal,
      read: async () => {
        controller.abort();
        return ids(1, 100);
      },
    });
    expect(only(results)).toMatchObject({
      complete: false,
      reason: 'reaction-changed-during-fetch',
    });
  });

  it('marks every stream incomplete when the message changed during the whole fetch', async () => {
    let changed = false;
    let reads = 0;
    const { results } = await run({
      streams: [{ emoji: 'x', kinds: ['normal', 'burst'] }],
      isCurrent: () => !changed,
      read: async () => {
        reads += 1;
        // The last read completes, but the message changed meanwhile.
        if (reads === 2) changed = true;
        return ids(reads, 1);
      },
    });
    expect(results.map((result) => [result.kind, result.complete, result.reason])).toEqual([
      ['normal', false, 'reaction-changed-during-fetch'],
      ['burst', false, 'reaction-changed-during-fetch'],
    ]);
  });
});

describe('ArchiveReactionRefreshError', () => {
  it('lists the reason of each incomplete stream and defaults a missing one', () => {
    const error = new ArchiveReactionRefreshError('incomplete', [
      { complete: true },
      { complete: false, reason: 'denied' },
      { complete: false },
    ]);
    expect(error.reasons).toEqual(['denied', 'incomplete']);
    expect(error.cause).toBeUndefined();
  });

  it('prefers a Discord API error as the cause, then the first thrown value', () => {
    const plain = new Error('timeout');
    const api = Object.assign(new Error('Missing Access'), { code: 50001 });
    const withStatus = Object.assign(new Error('Bad gateway'), { status: 502 });
    expect(
      new ArchiveReactionRefreshError('x', [
        { complete: false, error: plain },
        { complete: false, error: api },
      ]).cause,
    ).toBe(api);
    expect(
      new ArchiveReactionRefreshError('x', [{ complete: false, error: withStatus }]).cause,
    ).toBe(withStatus);
    expect(
      new ArchiveReactionRefreshError('x', [
        { complete: false, error: 'text' },
        { complete: false, error: plain },
      ]).cause,
    ).toBe('text');
  });
});
