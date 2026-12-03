import { describe, expect, it, vi } from 'vitest';
import { ArchiveLimitExceededError } from '../../../src/core/archive/errors';
import { ARCHIVE_LIMITS } from '../../../src/core/archive/limits';
import { normalizeMessage } from '../../../src/core/archive/normalize';
import { ArchivePolicySchema } from '../../../src/core/archive/policy';
import type { ArchiveMessage, ArchiveSnapshot } from '../../../src/core/archive/types';
import {
  HistoryPageWrite,
  nextSnapshotBatch,
  reactionsCurrent,
} from '../../../src/plugins/message-backup/runtime/history-page-write';
import type { SourceObservations } from '../../../src/plugins/message-backup/runtime/observations';
import type { ArchiveGuildState } from '../../../src/plugins/message-backup/runtime/worker-context';

const human = { id: '7', username: 'u', bot: false };
const rawMessage = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  channel_id: '10',
  author: human,
  content: 'hi',
  ...extra,
});
const snapshotOf = (raw: Record<string, unknown>): ArchiveSnapshot =>
  normalizeMessage(raw, { channelId: '10', observedAt: 1000 });

describe('nextSnapshotBatch', () => {
  it('stops before a repeated identity', () => {
    const page = ['1', '2', '1', '3'].map((id) => snapshotOf(rawMessage(id)));
    expect(nextSnapshotBatch(page, 0).map((s) => s._id)).toEqual(['1', '2']);
    expect(nextSnapshotBatch(page, 2).map((s) => s._id)).toEqual(['1', '3']);
  });

  it('stops at the document limit', () => {
    const page = Array.from({ length: ARCHIVE_LIMITS.batchDocuments + 1 }, (_, index) =>
      snapshotOf(rawMessage(String(index + 1))),
    );
    expect(nextSnapshotBatch(page, 0)).toHaveLength(ARCHIVE_LIMITS.batchDocuments);
  });

  it('stops at the byte limit but always takes one document', () => {
    const large = 'x'.repeat(ARCHIVE_LIMITS.batchBytes);
    const page = [
      snapshotOf(rawMessage('1', { content: large })),
      snapshotOf(rawMessage('2', { content: large })),
    ];
    expect(nextSnapshotBatch(page, 0).map((s) => s._id)).toEqual(['1']);
  });
});

describe('reactionsCurrent', () => {
  const raw = rawMessage('1', {
    reactions: [{ emoji: { name: 'a' }, count: 1, count_details: { normal: 1, burst: 0 } }],
  });
  const state = {
    continuity: { continuousSince: 100 },
    dirty: { versionOf: () => undefined },
  } as unknown as ArchiveGuildState;
  const observations = { unchanged: () => true };
  const observation = { since: 5, gapVersion: 0, valid: true };
  const stored = (overrides: Partial<ArchiveMessage> = {}): ArchiveMessage =>
    ({
      _id: '1',
      reactionsFreshAt: 200,
      reactions: [{ emoji: { name: 'a' }, count: 1, countDetails: { normal: 1, burst: 0 } }],
      reactionGenerations: { 'a:0': { complete: true }, 'a:1': { complete: true } },
      ...overrides,
    }) as unknown as ArchiveMessage;

  it('keeps lists refreshed during lossless capture with unchanged counts', () => {
    expect(reactionsCurrent(observations, state, raw, stored(), observation)).toBe(true);
  });

  it.each([
    { name: 'no stored copy', value: null },
    { name: 'a refresh before lossless capture', value: stored({ reactionsFreshAt: 50 }) },
    { name: 'a stale mark', value: stored({ reactionsStaleAt: 300 }) },
    {
      name: 'an incomplete stream',
      value: stored({ reactionGenerations: { 'a:0': { complete: true } } } as never),
    },
    { name: 'changed counts', value: stored({ reactions: [] }) },
  ])('rereads lists with $name', ({ value }) => {
    expect(reactionsCurrent(observations, state, raw, value, observation)).toBe(false);
  });

  it('rereads lists whose evidence changed since it was read', () => {
    expect(reactionsCurrent({ unchanged: () => false }, state, raw, stored(), observation)).toBe(
      false,
    );
    expect(reactionsCurrent(observations, state, rawMessage('1'), stored(), observation)).toBe(
      false,
    );
  });
});

describe('HistoryPageWrite', () => {
  const policy = ArchivePolicySchema.parse({ guildIds: ['1'] });
  const setup = (raws: Record<string, unknown>[], stored = new Map<string, ArchiveMessage>()) => {
    const loadSnapshotBatch = vi.fn(async (_ids: readonly string[]) => stored);
    const persistSnapshotsBatch = vi.fn(
      async (pending: readonly ArchiveSnapshot[], _options: unknown) =>
        pending.map(() => 'inserted' as const),
    );
    const discardUnresolved = vi.fn(async () => undefined);
    const findMessage = vi.fn(async () => null);
    const state = {
      repos: {
        messages: { loadSnapshotBatch, persistSnapshotsBatch, discardUnresolved, findMessage },
      },
      storage: { withReservation: (_b: number, _bulk: boolean, run: () => unknown) => run() },
      writer: { run: (operation: () => unknown) => operation() },
      continuity: { continuousSince: 0, gapVersion: 0 },
      dirty: { versionOf: () => undefined },
    } as unknown as ArchiveGuildState;
    const evidence = new Map<object, { since: number; gapVersion: number; valid: boolean }>();
    const observations = {
      get: (raw: object) => evidence.get(raw),
      unchanged: () => true,
    } as unknown as SourceObservations;
    const write = (signal = new AbortController().signal, reuseReactions = false) =>
      new HistoryPageWrite(
        policy,
        observations,
        { state, raws, channelId: '10', location: { guildId: '1' }, signal, reuseReactions },
        raws.map(snapshotOf),
      );
    return {
      write,
      evidence,
      loadSnapshotBatch,
      persistSnapshotsBatch,
      discardUnresolved,
      findMessage,
    };
  };

  it('writes admitted messages and marks their lists stale for a refresh', async () => {
    const raws = [rawMessage('1'), rawMessage('2', { reactions: [] })];
    const f = setup(raws);
    f.evidence.set(raws[1]!, { since: 1, gapVersion: 0, valid: true });
    const write = f.write();
    await write.run(async () => {});
    expect(write.admitted).toEqual([true, true]);
    expect(write.counts).toEqual({ inserted: 2, updated: 0, unchanged: 0, durable: 2 });
    expect([...write.staleMarked]).toEqual([0]);
    expect([...write.emptyFinalized]).toEqual([1]);
    const [, options] = f.persistSnapshotsBatch.mock.calls[0]!;
    const contexts = (options as { snapshotContexts: { emptyReactions?: unknown }[] })
      .snapshotContexts;
    expect(contexts[0]).toMatchObject({ observed: null, staleReactions: 1000 });
    expect(contexts[1]?.emptyReactions).toBeDefined();
  });

  it('rejects a message outside the policy and discards its unresolved copy', async () => {
    const bot = rawMessage('1', { author: { id: '8', username: 'b', bot: true } });
    const stored = new Map([['1', { _id: '1' } as ArchiveMessage]]);
    const f = setup([bot], stored);
    const write = f.write();
    await write.run(async () => {});
    expect(write.admitted).toEqual([false]);
    expect(f.discardUnresolved).toHaveBeenCalledWith({ _id: '1' });
    expect(f.persistSnapshotsBatch).not.toHaveBeenCalled();
  });

  it('keeps lists proven current on a periodic pass', async () => {
    const raw = rawMessage('1', {
      reactions: [{ emoji: { name: 'a' }, count: 1, count_details: { normal: 1, burst: 0 } }],
    });
    const stored = new Map([
      [
        '1',
        {
          _id: '1',
          reactionsFreshAt: 10,
          reactions: [{ emoji: { name: 'a' }, count: 1, countDetails: { normal: 1, burst: 0 } }],
          reactionGenerations: { 'a:0': { complete: true }, 'a:1': { complete: true } },
        } as unknown as ArchiveMessage,
      ],
    ]);
    const f = setup([raw], stored);
    f.evidence.set(raw, { since: 1, gapVersion: 0, valid: true });
    const write = f.write(undefined, true);
    await write.run(async () => {});
    expect([...write.reused]).toEqual([0]);
    expect([...write.staleMarked]).toEqual([]);
  });

  it('shrinks a turn whose stored documents exceed the read limit', async () => {
    const f = setup([rawMessage('1'), rawMessage('2'), rawMessage('3')]);
    f.loadSnapshotBatch.mockRejectedValue(new ArchiveLimitExceededError('too large'));
    const write = f.write();
    await write.run(async () => {});
    expect(f.persistSnapshotsBatch).toHaveBeenCalledTimes(3);
    expect(f.findMessage).toHaveBeenCalledTimes(3);
    expect(write.counts.durable).toBe(3);
  });

  it('propagates other read failures and stops when cancelled', async () => {
    const failing = setup([rawMessage('1')]);
    failing.loadSnapshotBatch.mockRejectedValue(new Error('db down'));
    await expect(failing.write().run(async () => {})).rejects.toThrow('db down');
    const controller = new AbortController();
    controller.abort();
    const cancelled = setup([rawMessage('1')]);
    await expect(cancelled.write(controller.signal).run(async () => {})).rejects.toThrow(
      'Archive page cancelled before write',
    );
  });

  it('counts stale and filled outcomes without publishing their empty evidence', async () => {
    const raws = [rawMessage('1', { reactions: [] }), rawMessage('2', { reactions: [] })];
    const f = setup(raws);
    for (const raw of raws) f.evidence.set(raw, { since: 1, gapVersion: 0, valid: true });
    f.persistSnapshotsBatch.mockResolvedValue(['stale', 'filled'] as never);
    const write = f.write();
    await write.run(async () => {});
    expect(write.counts).toEqual({ inserted: 0, updated: 1, unchanged: 1, durable: 2 });
    expect(write.emptyFinalized.size).toBe(0);
  });
});
