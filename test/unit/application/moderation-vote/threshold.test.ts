import { Collection, type Message } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  countActiveAuthors,
  requiredVotes,
} from '../../../../src/application/moderation-vote/threshold';

const message = (
  id: number,
  authorId: string,
  createdTimestamp: number,
  extra: Partial<{ bot: boolean; webhookId: string | null; system: boolean }> = {},
): Message =>
  ({
    id: String(100000000000000000n + BigInt(id)),
    author: { id: authorId, bot: extra.bot ?? false },
    webhookId: extra.webhookId ?? null,
    system: extra.system ?? false,
    createdTimestamp,
  }) as unknown as Message;

const pages = (batches: readonly Message[][]) => {
  const fetch = vi.fn(async () => {
    const batch = batches[fetch.mock.calls.length - 1] ?? [];
    return new Collection(batch.map((entry) => [entry.id, entry]));
  });
  return { messages: { fetch } };
};

describe('requiredVotes', () => {
  it('uses the fixed threshold unchanged', () => {
    expect(requiredVotes('fixed', 7, 30, 1000)).toBe(7);
  });
  it.each([
    [0, 30, 2],
    [3, 30, 2],
    [10, 30, 3],
    [11, 30, 4],
    [200, 30, 60],
    [1, 100, 2],
  ])('rounds %i active members at %i%% up to %i, never below two', (active, ratio, expected) => {
    expect(requiredVotes('dynamic', 5, ratio, active)).toBe(expected);
  });
});

describe('countActiveAuthors', () => {
  it('counts distinct human authors since the cut-off, skipping bots, webhooks and exclusions', async () => {
    const channel = pages([
      [
        message(10, 'alice', 500),
        message(9, 'alice', 450),
        message(8, 'bob', 400),
        message(7, 'bot', 400, { bot: true }),
        message(6, 'hook', 400, { webhookId: 'w' }),
        message(5, 'sys', 400, { system: true }),
        message(4, 'target', 400),
        message(3, 'carol', 50),
      ],
    ]);
    await expect(countActiveAuthors(channel, 100, new Set(['target']))).resolves.toEqual({
      count: 2,
      capped: false,
    });
    expect(channel.messages.fetch).toHaveBeenCalledTimes(1);
  });

  it('pages backwards from the oldest message until the window is covered', async () => {
    const first = Array.from({ length: 100 }, (_, index) =>
      message(1000 - index, `user-${index % 3}`, 500),
    );
    const channel = pages([first, [message(10, 'late', 400), message(9, 'old', 10)]]);
    await expect(countActiveAuthors(channel, 100, new Set())).resolves.toEqual({
      count: 4,
      capped: false,
    });
    expect(channel.messages.fetch).toHaveBeenLastCalledWith({
      limit: 100,
      before: String(100000000000000000n + 901n),
    });
  });

  it('stops at 1000 messages and reports a lower bound', async () => {
    let next = 100_000;
    const full = () =>
      Array.from({ length: 100 }, () => {
        next -= 1;
        return message(next, `user-${next % 50}`, 500);
      });
    const channel = pages(Array.from({ length: 11 }, full));
    await expect(countActiveAuthors(channel, 100, new Set())).resolves.toEqual({
      count: 50,
      capped: true,
    });
    expect(channel.messages.fetch).toHaveBeenCalledTimes(10);
  });

  it('propagates read failures so callers can refuse to start', async () => {
    const channel = {
      messages: { fetch: vi.fn(async () => Promise.reject(new Error('Missing Access'))) },
    };
    await expect(countActiveAuthors(channel, 0, new Set())).rejects.toThrow('Missing Access');
  });

  it('rejects a history page that does not advance', async () => {
    const page = Array.from({ length: 100 }, (_, index) => message(index, 'same', 500));
    const fetch = vi.fn(async () => new Collection(page.map((entry) => [entry.id, entry])));
    await expect(countActiveAuthors({ messages: { fetch } }, 0, new Set())).rejects.toThrow(
      'did not advance',
    );
  });
});
