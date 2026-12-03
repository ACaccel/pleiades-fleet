import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArchiveBackpressureError } from '../../../src/core/archive/errors';
import {
  ArchiveScheduler,
  archiveRouteOf,
  mapArchiveChannels,
} from '../../../src/plugins/message-backup/flow/scheduler';

afterEach(() => vi.useRealTimers());

const never = () => new Promise<never>(() => undefined);

describe('ArchiveScheduler options and cancellation', () => {
  it.each([0, -1, 1.5, Number.NaN])('refuses a queue limit of %s', (maxQueued) => {
    expect(() => new ArchiveScheduler({ maxQueued })).toThrow('invalid-archive-queue-limit');
  });

  it('rejects a read whose signal is already aborted without queueing it', async () => {
    const scheduler = new ArchiveScheduler({ concurrency: 1 });
    const controller = new AbortController();
    controller.abort();
    const operation = vi.fn(async () => 'x');
    await expect(
      scheduler.run('k', 'history', operation, { signal: controller.signal }),
    ).rejects.toThrow('archive-read-cancelled');
    expect(operation).not.toHaveBeenCalled();
    expect(scheduler.snapshot().queued).toBe(0);
  });

  it('removes a queued read from the queue when its signal aborts', async () => {
    const scheduler = new ArchiveScheduler({ concurrency: 1 });
    void scheduler.run('busy', 'history', never).catch(() => undefined);
    const controller = new AbortController();
    const queued = scheduler.run('later', 'history', async () => 'x', {
      signal: controller.signal,
    });
    expect(scheduler.snapshot().queued).toBe(1);
    controller.abort();
    await expect(queued).rejects.toThrow('archive-read-cancelled');
    expect(scheduler.snapshot().queued).toBe(0);
    scheduler.stop();
  });

  it('lets consumers with one cancellation authority share an in-flight read but not others', async () => {
    const scheduler = new ArchiveScheduler({ concurrency: 2 });
    const releases: ((value: string) => void)[] = [];
    const operation = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releases.push(resolve);
        }),
    );
    const first = new AbortController();
    const second = new AbortController();
    const a = scheduler.run('page', 'history', operation, { signal: first.signal });
    const b = scheduler.run('page', 'history', operation, { signal: first.signal });
    const c = scheduler.run('page', 'history', operation, { signal: second.signal });
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    await vi.waitFor(() => expect(operation).toHaveBeenCalledTimes(2));
    releases.forEach((release) => release('done'));
    await expect(Promise.all([a, c])).resolves.toEqual(['done', 'done']);
    scheduler.stop();
  });

  it('refuses new reads after stop and fails the ones still queued', async () => {
    const scheduler = new ArchiveScheduler({ concurrency: 1 });
    void scheduler.run('busy', 'history', never).catch(() => undefined);
    const queued = scheduler.run('later', 'history', async () => 'x');
    const reason = new Error('owner gone');
    scheduler.stop(reason);
    await expect(queued).rejects.toBe(reason);
    await expect(scheduler.run('after', 'history', async () => 'x')).rejects.toBe(reason);
  });

  it('refuses a background read once the queue is full', async () => {
    const scheduler = new ArchiveScheduler({ concurrency: 1, maxQueued: 1 });
    void scheduler.run('busy', 'history', never).catch(() => undefined);
    void scheduler.run('queued', 'history', never).catch(() => undefined);
    await expect(scheduler.run('over', 'history', async () => 'x')).rejects.toBeInstanceOf(
      ArchiveBackpressureError,
    );
    expect(scheduler.snapshot().queued).toBe(1);
    scheduler.stop();
  });
});

describe('ArchiveScheduler waits announced by Discord', () => {
  it('ignores a wait that is not in the future', () => {
    const scheduler = new ArchiveScheduler();
    scheduler.observeWait({ global: true, deadlineAt: Number.NaN } as never);
    scheduler.observeWait({ global: true, deadlineAt: Date.now() - 1 } as never);
    expect(scheduler.snapshot()).toMatchObject({ waitingResources: 0 });
    expect(scheduler.snapshot()).not.toHaveProperty('globalWaitUntil');
  });

  it('reports a global wait until it passes and keeps the longest one', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const scheduler = new ArchiveScheduler();
    scheduler.observeWait({ global: true, deadlineAt: 1_005_000 } as never);
    scheduler.observeWait({ global: true, deadlineAt: 1_002_000 } as never);
    expect(scheduler.snapshot().globalWaitUntil).toBe(1_005_000);
    vi.setSystemTime(1_006_000);
    expect(scheduler.snapshot()).not.toHaveProperty('globalWaitUntil');
  });

  it('counts waits per route and per channel and drops them when due', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const scheduler = new ArchiveScheduler();
    scheduler.observeWait({
      global: false,
      channelId: 'c1',
      route: 'messages',
      deadlineAt: 1_004_000,
    } as never);
    scheduler.observeWait({ global: false, channelId: 'c2', deadlineAt: 1_004_000 } as never);
    expect(scheduler.snapshot().waitingResources).toBe(2);
    vi.setSystemTime(1_005_000);
    expect(scheduler.snapshot().waitingResources).toBe(0);
  });

  it('keeps no more waits than the queue could hold', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const scheduler = new ArchiveScheduler({ maxQueued: 2 });
    for (const channelId of ['a', 'b', 'c'])
      scheduler.observeWait({ global: false, channelId, deadlineAt: 1_004_000 } as never);
    expect(scheduler.snapshot().waitingResources).toBe(2);
  });

  it('holds a read for a channel that announced a wait and runs it when the wait ends', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const scheduler = new ArchiveScheduler({ concurrency: 2 });
    scheduler.observeWait({ global: false, channelId: 'c1', deadlineAt: 1_004_000 } as never);
    const operation = vi.fn(async () => 'read');
    const read = scheduler.run('channel:c1:x', 'history', operation, {
      resource: { channelId: 'c1' },
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(operation).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(read).resolves.toBe('read');
  });
});

describe('scheduler helpers', () => {
  it('maps bucket templates to archive routes and ignores unknown ones', () => {
    expect(archiveRouteOf('/channels/:id/messages')).toBe('messages');
    expect(archiveRouteOf('/channels/:id/messages/:id/reactions/:reaction')).toBe('reactions');
    expect(archiveRouteOf('/guilds/:id')).toBeUndefined();
    expect(archiveRouteOf(undefined)).toBeUndefined();
  });

  it('refuses an unusable concurrency for channel mapping and keeps result order', async () => {
    await expect(mapArchiveChannels([1], async (v) => v, 0)).rejects.toThrow(
      'invalid-archive-concurrency',
    );
    const results = await mapArchiveChannels(
      [3, 1, 2],
      async (value) => {
        await new Promise((resolve) => setTimeout(resolve, value));
        return value * 10;
      },
      2,
    );
    expect(results).toEqual([30, 10, 20]);
  });

  it('stops handing out values after one worker fails and rethrows its error', async () => {
    const seen: number[] = [];
    await expect(
      mapArchiveChannels(
        [1, 2, 3, 4],
        async (value) => {
          seen.push(value);
          if (value === 1) throw new Error('first failed');
          return value;
        },
        1,
      ),
    ).rejects.toThrow('first failed');
    expect(seen).toEqual([1]);
  });
});
