import { Routes } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import {
  restDiscoveryAdapter,
  type ArchiveRest,
} from '../../../src/plugins/message-backup/flow/rest-discovery';

const GUILD = '900000000000000001';
const rawChannel = {
  id: '10',
  type: 0,
  parent_id: '5',
  name: 'general',
  thread_metadata: { archive_timestamp: '2026-01-01T00:00:00.000Z' },
};

const restReturning = (answer: unknown) => {
  const get = vi.fn(async (_route: string, _options?: unknown) => answer);
  return { rest: { get } as unknown as ArchiveRest, get };
};

describe('restDiscoveryAdapter channels', () => {
  it('maps the guild channel inventory and keeps the raw record as the source', async () => {
    const { rest, get } = restReturning([rawChannel, { id: '11', type: 4 }]);
    const channels = await restDiscoveryAdapter(rest, GUILD).channels();
    expect(get).toHaveBeenCalledExactlyOnceWith(Routes.guildChannels(GUILD), {});
    expect(channels).toEqual([
      {
        id: '10',
        type: 0,
        parentId: '5',
        name: 'general',
        archivedAt: '2026-01-01T00:00:00.000Z',
        source: rawChannel,
      },
      {
        id: '11',
        type: 4,
        parentId: undefined,
        name: undefined,
        archivedAt: undefined,
        source: { id: '11', type: 4 },
      },
    ]);
  });

  it.each([
    ['an object instead of a list', { channels: [] }],
    ['a record without an id', [{ type: 0 }]],
    ['a record with a textual type', [{ id: '1', type: 'text' }]],
  ])('refuses %s', async (_name, answer) => {
    const { rest } = restReturning(answer);
    await expect(restDiscoveryAdapter(rest, GUILD).channels()).rejects.toThrow(
      'invalid-channel-inventory',
    );
  });
});

describe('restDiscoveryAdapter active threads', () => {
  it('maps the active thread list', async () => {
    const { rest, get } = restReturning({ threads: [rawChannel] });
    const threads = await restDiscoveryAdapter(rest, GUILD).active();
    expect(get).toHaveBeenCalledWith(Routes.guildActiveThreads(GUILD), {});
    expect(threads.map((thread) => thread.id)).toEqual(['10']);
  });

  it.each([null, {}, { threads: 'x' }])('refuses the answer %j', async (answer) => {
    const { rest } = restReturning(answer);
    await expect(restDiscoveryAdapter(rest, GUILD).active()).rejects.toThrow(
      'invalid-active-thread-inventory',
    );
  });
});

describe('restDiscoveryAdapter archived threads', () => {
  it('reads a public page starting at the beginning', async () => {
    const { rest, get } = restReturning({ threads: [rawChannel], has_more: true });
    const page = await restDiscoveryAdapter(rest, GUILD).archived('5', 'public');
    const [route, options] = get.mock.calls[0]!;
    expect(route).toBe(Routes.channelThreads('5', 'public'));
    expect((options as { query: URLSearchParams }).query.toString()).toBe('limit=100');
    expect(page).toMatchObject({ hasMore: true });
    expect(page.locations).toHaveLength(1);
  });

  it('continues before a thread and reads joined private threads from their own route', async () => {
    const { rest, get } = restReturning({ threads: [], has_more: false });
    await restDiscoveryAdapter(rest, GUILD).archived('5', 'joined-private', '2026-01-01');
    const [route, options] = get.mock.calls[0]!;
    expect(route).toBe(Routes.channelJoinedArchivedThreads('5'));
    expect((options as { query: URLSearchParams }).query.get('before')).toBe('2026-01-01');
  });

  it.each([
    ['without a list', { has_more: false }],
    ['without a continuation flag', { threads: [] }],
    ['with a non-boolean continuation flag', { threads: [], has_more: 'no' }],
    ['as null', null],
  ])('refuses an answer %s', async (_name, answer) => {
    const { rest } = restReturning(answer);
    await expect(restDiscoveryAdapter(rest, GUILD).archived('5', 'public')).rejects.toThrow(
      'invalid-archived-thread-inventory',
    );
  });
});

describe('restDiscoveryAdapter request routing', () => {
  it('passes the cancellation signal to every request', async () => {
    const controller = new AbortController();
    const { rest, get } = restReturning({ threads: [], has_more: false });
    const adapter = restDiscoveryAdapter(rest, GUILD, { signal: controller.signal });
    await adapter.archived('5', 'public');
    expect((get.mock.calls[0]![1] as { signal: AbortSignal }).signal).toBe(controller.signal);
  });

  it('refuses to start a request once cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { rest, get } = restReturning([]);
    await expect(
      restDiscoveryAdapter(rest, GUILD, { signal: controller.signal }).channels(),
    ).rejects.toThrow('archive-discovery-cancelled');
    expect(get).not.toHaveBeenCalled();
  });

  it('runs requests through the supplied scheduler under a stable key', async () => {
    const { rest } = restReturning({ threads: [], has_more: false });
    const keys: string[] = [];
    const request = async <T>(key: string, operation: () => Promise<T>): Promise<T> => {
      keys.push(key);
      return operation();
    };
    const adapter = restDiscoveryAdapter(rest, GUILD, { request });
    await adapter.channels().catch(() => undefined);
    await adapter.active().catch(() => undefined);
    await adapter.archived('5', 'private', '42');
    await adapter.archived('5', 'public');
    expect(keys).toEqual([
      `discovery:${GUILD}:channels`,
      `discovery:${GUILD}:active`,
      'discovery:5:private:42',
      'discovery:5:public:',
    ]);
  });
});
