import { describe, expect, it } from 'vitest';

import { ArchiveBackpressureError } from '../../../src/core/archive/errors';
import { ArchivePipelineBudget } from '../../../src/plugins/message-backup/flow/pipeline';

const settled = async (promise: Promise<unknown>): Promise<'pending' | 'resolved' | 'rejected'> => {
  let state: 'pending' | 'resolved' | 'rejected' = 'pending';
  promise.then(
    () => (state = 'resolved'),
    () => (state = 'rejected'),
  );
  await Promise.resolve();
  await Promise.resolve();
  return state;
};

describe('ArchivePipelineBudget validation', () => {
  it.each([1, 0, -4, 2.5, Number.NaN])('refuses a capacity of %s bytes', (capacity) => {
    expect(() => new ArchivePipelineBudget(capacity)).toThrow('invalid-archive-pipeline-budget');
  });

  it.each([0, -1, 1.5])('refuses a waiting limit of %s', (limit) => {
    expect(() => new ArchivePipelineBudget(100, limit)).toThrow(
      'invalid-archive-pipeline-queue-limit',
    );
  });

  it('splits the capacity into a history and a reaction lane', () => {
    const budget = new ArchivePipelineBudget(80);
    expect(budget.snapshot()).toMatchObject({
      capacityBytes: 80,
      historyCapacityBytes: 70,
      reactionCapacityBytes: 10,
    });
  });
});

describe('ArchivePipelineBudget reservations', () => {
  it.each([0, -1, 1.5, Number.NaN, 71])(
    'rejects a reservation of %s bytes as unusable',
    async (bytes) => {
      const budget = new ArchivePipelineBudget(80);
      await expect(budget.reserve(bytes)).rejects.toThrow('archive-pipeline-item-too-large');
    },
  );

  it('rejects a reaction reservation larger than the reaction lane', async () => {
    const budget = new ArchivePipelineBudget(80);
    await expect(budget.reserve(11, undefined, 'reactions')).rejects.toThrow(
      'archive-pipeline-item-too-large',
    );
  });

  it('rejects a reservation whose signal is already aborted', async () => {
    const budget = new ArchivePipelineBudget(80);
    const controller = new AbortController();
    controller.abort();
    await expect(budget.reserve(5, controller.signal)).rejects.toThrow(
      'archive-pipeline-cancelled',
    );
    expect(budget.snapshot().reservedBytes).toBe(0);
  });

  it('turns away a reservation once the waiting queue is full', async () => {
    const budget = new ArchivePipelineBudget(80, 1);
    const held = await budget.reserve(70);
    const waiting = budget.reserve(5);
    await expect(budget.reserve(5)).rejects.toBeInstanceOf(ArchiveBackpressureError);
    held();
    (await waiting)();
    expect(budget.snapshot().reservedBytes).toBe(0);
  });

  it('removes a waiting reservation when its signal aborts and lets the next one in', async () => {
    const budget = new ArchivePipelineBudget(80);
    const held = await budget.reserve(70);
    const controller = new AbortController();
    const cancelled = budget.reserve(30, controller.signal);
    const behind = budget.reserve(60);
    expect(budget.snapshot().waiting).toBe(2);
    controller.abort();
    await expect(cancelled).rejects.toThrow('archive-pipeline-cancelled');
    expect(budget.snapshot().waiting).toBe(1);
    held();
    (await behind)();
  });

  it('releases a reservation once and ignores a second release', async () => {
    const budget = new ArchivePipelineBudget(80);
    const release = await budget.reserve(20);
    release();
    release();
    expect(budget.snapshot().reservedBytes).toBe(0);
  });
});

describe('ArchivePipelineBudget shrink and grow', () => {
  it('returns bytes on shrink and refuses a shrink that is not smaller or after release', async () => {
    const budget = new ArchivePipelineBudget(80);
    const release = await budget.reserve(40);
    release.shrink(10);
    expect(budget.snapshot().historyReservedBytes).toBe(10);
    release.shrink(10);
    expect(() => release.shrink(11)).toThrow('invalid-archive-pipeline-shrink');
    expect(() => release.shrink(0)).toThrow('invalid-archive-pipeline-shrink');
    expect(() => release.shrink(1.5)).toThrow('invalid-archive-pipeline-shrink');
    release();
    expect(() => release.shrink(1)).toThrow('archive-pipeline-reservation-released');
  });

  it('wakes the next waiter with the bytes a shrink gave back', async () => {
    const budget = new ArchivePipelineBudget(80);
    const held = await budget.reserve(70);
    const next = budget.reserve(30);
    expect(await settled(next)).toBe('pending');
    held.shrink(30);
    (await next)();
    held();
  });

  it('grows a reservation in place when room is free', async () => {
    const budget = new ArchivePipelineBudget(80);
    const release = await budget.reserve(10);
    await release.grow(30);
    expect(budget.snapshot()).toMatchObject({ historyReservedBytes: 30, grown: 1, grownWaited: 0 });
    await release.grow(20);
    expect(budget.snapshot().grown).toBe(1);
    release();
  });

  it.each([0, 71, 1.5])('refuses to grow to %s bytes', async (bytes) => {
    const budget = new ArchivePipelineBudget(80);
    const release = await budget.reserve(10);
    await expect(release.grow(bytes)).rejects.toThrow(
      bytes === 0 || bytes === 1.5
        ? 'archive-pipeline-item-too-large'
        : 'archive-pipeline-item-too-large',
    );
    release();
  });

  it('refuses to grow a released reservation or with an aborted signal', async () => {
    const budget = new ArchivePipelineBudget(80);
    const release = await budget.reserve(10);
    const controller = new AbortController();
    controller.abort();
    await expect(release.grow(20, controller.signal)).rejects.toThrow('archive-pipeline-cancelled');
    release();
    await expect(release.grow(20)).rejects.toThrow('archive-pipeline-reservation-released');
  });

  it('makes a grower wait ahead of new requests and counts it as waited', async () => {
    const budget = new ArchivePipelineBudget(80);
    const other = await budget.reserve(40);
    const grower = await budget.reserve(20);
    const growing = grower.grow(60);
    const newcomer = budget.reserve(5);
    expect(budget.snapshot()).toMatchObject({ waiting: 2, grown: 1, grownWaited: 1 });
    other();
    await growing;
    // The grower got its 60 first; the newcomer fits beside it afterwards.
    expect(budget.snapshot().historyReservedBytes).toBe(65);
    (await newcomer)();
    grower();
    expect(budget.snapshot().reservedBytes).toBe(0);
  });

  it('keeps a second grower waiting until the first one has its room', async () => {
    const budget = new ArchivePipelineBudget(80);
    const a = await budget.reserve(30);
    const b = await budget.reserve(30);
    const first = a.grow(60);
    const second = b.grow(40);
    await first;
    expect(await settled(second)).toBe('pending');
    expect(budget.snapshot()).toMatchObject({ waiting: 1, grown: 2, grownWaited: 2 });
    a();
    await second;
    expect(budget.snapshot().historyReservedBytes).toBe(40);
    b();
    expect(budget.snapshot().reservedBytes).toBe(0);
  });

  it('gives the bytes back when a grower is released while waiting', async () => {
    const budget = new ArchivePipelineBudget(80);
    const holder = await budget.reserve(60);
    const grower = await budget.reserve(10);
    const growing = grower.grow(40);
    grower();
    holder();
    await growing;
    expect(budget.snapshot().reservedBytes).toBe(0);
  });

  it('cancels a waiting grower without leaking its reservation', async () => {
    const budget = new ArchivePipelineBudget(80);
    const holder = await budget.reserve(60);
    const grower = await budget.reserve(10);
    const controller = new AbortController();
    const growing = grower.grow(40, controller.signal);
    controller.abort();
    await expect(growing).rejects.toThrow('archive-pipeline-cancelled');
    holder();
    grower();
    expect(budget.snapshot().reservedBytes).toBe(0);
  });
});

describe('ArchivePipelineBudget statistics', () => {
  it('totals stage counts, time and bytes and ignores values that are not usable', () => {
    const budget = new ArchivePipelineBudget(80);
    budget.record('reactions', 10, 100);
    budget.record('reactions', Number.NaN, -5);
    budget.record('reactions', -3, Number.POSITIVE_INFINITY);
    const { stages } = budget.snapshot();
    expect(stages.reactions).toEqual({ count: 3, durationMs: 10, bytes: 100 });
  });

  it('tracks the peak and counts waiters per lane', async () => {
    const budget = new ArchivePipelineBudget(80);
    const history = await budget.reserve(70);
    const reaction = await budget.reserve(10, undefined, 'reactions');
    const waitingHistory = budget.reserve(5);
    const waitingReaction = budget.reserve(5, undefined, 'reactions');
    expect(budget.snapshot()).toMatchObject({
      peakReservedBytes: 80,
      historyWaiting: 1,
      reactionWaiting: 1,
      waiting: 2,
    });
    history();
    reaction();
    (await waitingHistory)();
    (await waitingReaction)();
    expect(budget.snapshot().reservedBytes).toBe(0);
  });
});
