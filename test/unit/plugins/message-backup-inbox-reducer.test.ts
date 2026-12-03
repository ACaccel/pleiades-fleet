import { Routes } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import type { ArchiveInboxEntry, ArchiveMessage } from '../../../src/core/archive/types';
import {
  ArchiveInboxInvalidError,
  ArchiveInboxOversizedError,
} from '../../../src/persistence/repositories/archive-inbox.parse';
import { ARCHIVE_INBOX_MAX_CLAIMS } from '../../../src/plugins/message-backup/runtime/inbox-failure';
import { ArchiveInboxReducer } from '../../../src/plugins/message-backup/runtime/inbox-reducer';
import { ArchiveSerialWriter } from '../../../src/plugins/message-backup/runtime/serial-writer';
import { spyLogger } from '../../fixtures/runtime';

const NOW = 1_800_000_000_000;

const delivery = {
  state: 'processing' as const,
  attempts: 0,
  observedAt: NOW - 1000,
};

const snapshotEntry = (overrides: Record<string, unknown> = {}): ArchiveInboxEntry =>
  ({
    ...delivery,
    eventId: 'e1',
    kind: 'snapshot',
    messageId: 'm1',
    channelId: 'c1',
    payload: { snapshot: { _id: 'm1', channelId: 'c1' }, channel: { name: 'room' }, create: true },
    ...overrides,
  }) as ArchiveInboxEntry;

const reactionEntry = (overrides: Record<string, unknown> = {}): ArchiveInboxEntry =>
  ({
    ...delivery,
    eventId: 'e2',
    kind: 'reaction',
    messageId: 'm1',
    channelId: 'c1',
    payload: {},
    ...overrides,
  }) as ArchiveInboxEntry;

const deleteEntry = (overrides: Record<string, unknown> = {}): ArchiveInboxEntry =>
  ({
    ...delivery,
    eventId: 'e3',
    kind: 'delete',
    messageId: 'm1',
    channelId: 'c1',
    payload: {},
    ...overrides,
  }) as ArchiveInboxEntry;

const gapEntry = (overrides: Record<string, unknown> = {}): ArchiveInboxEntry =>
  ({
    ...delivery,
    eventId: 'e4',
    kind: 'gap',
    channelId: 'c1',
    payload: { reason: 'gateway' },
    ...overrides,
  }) as ArchiveInboxEntry;

const storedMessage = (overrides: Partial<ArchiveMessage> = {}): ArchiveMessage =>
  ({ _id: 'm1', channelId: 'c1', ...overrides }) as ArchiveMessage;

interface Options {
  readonly claims?: ArchiveInboxEntry[][];
  readonly stopped?: boolean;
  readonly ready?: boolean;
  readonly inboxLoop?: boolean;
}

const setup = (options: Options = {}) => {
  const logger = spyLogger();
  const queue = [...(options.claims ?? [])];
  const inbox = {
    claimInboxBatch: vi.fn(
      async (..._args: unknown[]): Promise<readonly ArchiveInboxEntry[]> => queue.shift() ?? [],
    ),
    deadLetterInbox: vi.fn(async (..._args: unknown[]) => undefined),
    renewInboxBatch: vi.fn(async (..._args: unknown[]) => undefined),
    ackInbox: vi.fn(async (..._args: unknown[]) => undefined),
    deferInbox: vi.fn(async (..._args: unknown[]) => undefined),
    releaseInbox: vi.fn(async (..._args: unknown[]) => undefined),
    hasNewerOpenEvent: vi.fn(async () => false),
    olderOpenSnapshot: vi.fn(async (): Promise<{ nextAttemptAt?: number } | null> => null),
  };
  const channels = {
    findChannel: vi.fn(async (): Promise<Record<string, unknown> | undefined> => undefined),
    upsertChannel: vi.fn(async (..._args: unknown[]) => undefined),
  };
  const messages = { tombstone: vi.fn(async (..._args: unknown[]) => undefined) };
  const reactions = { markReactionsStale: vi.fn(async (..._args: unknown[]) => undefined) };
  const state = {
    ready: options.ready ?? true,
    conn: { guildId: 'guild-1' },
    repos: { inbox, channels, messages, reactions },
    inbox: {} as {
      draining?: Promise<number>;
      drainWarned?: boolean;
      loop?: unknown;
      run?: unknown;
    },
    captureVersions: new Map<string, { messageId: string; version: number }>(),
    dirty: { settle: vi.fn(), versionOf: vi.fn((): number | undefined => undefined) },
    signal: new AbortController(),
    continuity: { continuousSince: 0 },
    writer: new ArchiveSerialWriter(4),
    storage: {
      withReservation: async (_bytes: number, _foreground: boolean, work: () => Promise<unknown>) =>
        work(),
    },
  };
  const rest = { get: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ id: 'm1' })) };
  const ctx = {
    stopped: options.stopped ?? false,
    initialize: vi.fn(async () => state),
    durations: { inboxEvents: 0, inboxLatencyMs: 0 },
    scheduler: {
      run: vi.fn(async (_key: string, _lane: string, work: () => Promise<unknown>) => work()),
    },
    options: {
      client: { rest },
      config: { job_poll_seconds: 5 },
      inboxLoop: options.inboxLoop,
      inboxRetryBaseMs: 1,
      logger,
    },
  };
  const deps = {
    continuity: { flagGap: vi.fn(async (..._args: unknown[]) => undefined) },
    locator: {
      channelLocation: vi.fn(async (..._args: unknown[]) => ({ guildId: 'guild-1' })),
      registerChannel: vi.fn(async (..._args: unknown[]) => undefined),
    },
    ingestor: {
      findMessage: vi.fn(async (): Promise<ArchiveMessage | null> => null),
      ingest: vi.fn(async (..._args: unknown[]) => undefined),
      saveSnapshot: vi.fn(async (..._args: unknown[]) => ({
        outcome: 'message' as const,
        previous: null as ArchiveMessage | null,
      })),
    },
    observations: {
      read: vi.fn(async (_state: unknown, work: () => Promise<unknown>) => work()),
    },
  };
  const reducer = new ArchiveInboxReducer(ctx as never, deps as never);
  return { reducer, ctx, state, inbox, channels, messages, reactions, deps, rest, logger };
};

const discordError = (code: number, status: number) =>
  Object.assign(new Error('Discord API error'), { code, status });

describe('ArchiveInboxReducer.drainInbox', () => {
  it('reports nothing for a guild that is not ready', async () => {
    const { reducer, inbox } = setup({ ready: false });
    expect(await reducer.drainInbox('guild-1')).toBe(0);
    expect(inbox.claimInboxBatch).not.toHaveBeenCalled();
  });

  it('shares one round between concurrent callers', async () => {
    const { reducer, inbox } = setup({ claims: [[deleteEntry()]] });
    const [first, second] = await Promise.all([
      reducer.drainInbox('guild-1'),
      reducer.drainInbox('guild-1'),
    ]);
    expect(first).toBe(1);
    expect(second).toBe(1);
    expect(inbox.claimInboxBatch).toHaveBeenCalledTimes(2);
  });

  it('stops at the limit and claims no more than the remaining budget', async () => {
    const { reducer, inbox } = setup({
      claims: [
        [deleteEntry({ eventId: 'a' }), deleteEntry({ eventId: 'b' })],
        [deleteEntry({ eventId: 'c' })],
      ],
    });
    expect(await reducer.drainInbox('guild-1', 2)).toBe(2);
    expect(inbox.claimInboxBatch).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.any(Number),
      60000,
      2,
    );
  });

  it('stops claiming once the worker is stopped', async () => {
    const { reducer, inbox } = setup({ stopped: true, claims: [[deleteEntry()]] });
    expect(await reducer.drainInbox('guild-1')).toBe(0);
    expect(inbox.claimInboxBatch).not.toHaveBeenCalled();
  });
});

describe('ArchiveInboxReducer event outcomes', () => {
  it('acknowledges a deleted message as a tombstone and counts the event', async () => {
    const { reducer, ctx, inbox, messages, state } = setup({ claims: [[deleteEntry()]] });
    state.captureVersions.set('e3', { messageId: 'm1', version: 4 });
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    expect(await reducer.drainInbox('guild-1')).toBe(1);
    expect(messages.tombstone).toHaveBeenCalledWith('m1', 'c1', NOW - 1000);
    expect(inbox.ackInbox).toHaveBeenCalledWith('e3', expect.any(String));
    expect(state.dirty.settle).toHaveBeenCalledWith('m1', 4);
    expect(state.captureVersions.has('e3')).toBe(false);
    expect(ctx.durations).toEqual({ inboxEvents: 1, inboxLatencyMs: 1000 });
    expect(inbox.releaseInbox).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('flags a Gateway gap from its own event', async () => {
    const { reducer, deps, inbox, state } = setup({ claims: [[gapEntry()]] });
    await reducer.drainInbox('guild-1');
    expect(deps.continuity.flagGap).toHaveBeenCalledWith(state, NOW - 1000);
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
  });

  it('stores a complete message creation without reading it back', async () => {
    const { reducer, deps, inbox, rest, reactions } = setup({ claims: [[snapshotEntry()]] });
    await reducer.drainInbox('guild-1');
    expect(deps.locator.channelLocation).toHaveBeenCalledWith(
      expect.anything(),
      'c1',
      { name: 'room' },
      expect.any(Boolean),
    );
    expect(deps.ingestor.saveSnapshot.mock.calls[0]![3]).toEqual({
      bulk: false,
      createdAt: NOW - 1000,
    });
    expect(deps.locator.registerChannel).toHaveBeenCalledWith(expect.anything(), 'c1', {
      name: 'room',
    });
    expect(rest.get).not.toHaveBeenCalled();
    expect(reactions.markReactionsStale).not.toHaveBeenCalled();
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
  });

  it('reads an edited message again, marking its reactions stale first', async () => {
    const { reducer, deps, reactions, rest, scheduler } = (() => {
      const built = setup({
        claims: [[snapshotEntry({ payload: { snapshot: { _id: 'm1' }, channel: undefined } })]],
      });
      return { ...built, scheduler: built.ctx.scheduler };
    })();
    deps.ingestor.saveSnapshot.mockResolvedValue({ outcome: 'message', previous: storedMessage() });
    rest.get.mockResolvedValue({ id: 'm1', content: 'edited' });
    await reducer.drainInbox('guild-1');
    expect(reactions.markReactionsStale).toHaveBeenCalledWith('m1', NOW - 1000);
    expect(scheduler.run.mock.calls[0]![0]).toBe('live:c1:m1');
    expect(rest.get).toHaveBeenCalledWith(Routes.channelMessage('c1', 'm1'), expect.anything());
    expect(deps.ingestor.ingest).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'm1', content: 'edited' },
      { scope: { kind: 'all' } },
    );
  });

  it('rereads an edit without touching reaction lists that are known fresh', async () => {
    const { reducer, deps, reactions, rest } = setup({
      claims: [[snapshotEntry({ payload: { snapshot: { _id: 'm1' } } })]],
    });
    deps.ingestor.saveSnapshot.mockResolvedValue({
      outcome: 'message',
      previous: storedMessage({ reactionsFreshAt: NOW }),
    });
    await reducer.drainInbox('guild-1');
    expect(reactions.markReactionsStale).not.toHaveBeenCalled();
    expect(deps.ingestor.ingest).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      scope: { kind: 'none' },
    });
    expect(rest.get).toHaveBeenCalledOnce();
  });

  it('skips a rejected snapshot and leaves an interaction record without reading', async () => {
    const rejected = setup({ claims: [[snapshotEntry()]] });
    rejected.deps.ingestor.saveSnapshot.mockResolvedValue({
      outcome: 'rejected' as never,
      previous: null,
    });
    await rejected.reducer.drainInbox('guild-1');
    expect(rejected.deps.locator.registerChannel).not.toHaveBeenCalled();
    expect(rejected.inbox.ackInbox).toHaveBeenCalledOnce();

    const record = setup({ claims: [[snapshotEntry({ payload: { snapshot: { _id: 'm1' } } })]] });
    record.deps.ingestor.saveSnapshot.mockResolvedValue({
      outcome: 'interaction-record' as never,
      previous: null,
    });
    await record.reducer.drainInbox('guild-1');
    expect(record.rest.get).not.toHaveBeenCalled();
  });

  it('reads a reaction change only for the message it names, once its history is fresh', async () => {
    const { reducer, deps, rest, reactions } = setup({
      claims: [
        [reactionEntry({ payload: { target: { scope: 'emoji', emojiKey: 'x', type: 1 } } })],
      ],
    });
    deps.ingestor.findMessage.mockResolvedValue(
      storedMessage({ reactionsFreshAt: NOW, reactionsStaleAt: undefined }),
    );
    await reducer.drainInbox('guild-1');
    expect(reactions.markReactionsStale).toHaveBeenCalledOnce();
    expect(rest.get).toHaveBeenCalledOnce();
    expect(deps.ingestor.ingest).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      scope: { kind: 'some', keys: ['x'], type: 1, staleMark: NOW - 1000 },
    });
  });

  it('does not reread reactions of an interaction record', async () => {
    const { reducer, deps, rest } = setup({ claims: [[reactionEntry()]] });
    deps.ingestor.findMessage.mockResolvedValue(
      storedMessage({ excludedFields: ['reactions'] } as never),
    );
    await reducer.drainInbox('guild-1');
    expect(rest.get).not.toHaveBeenCalled();
  });

  it('answers only the newest of several events about one message', async () => {
    const { reducer, deps, rest, inbox } = setup({
      claims: [
        [
          reactionEntry({ eventId: 'old', payload: {} }),
          reactionEntry({ eventId: 'new', payload: {} }),
          deleteEntry({ eventId: 'gone', messageId: 'm2' }),
        ],
      ],
    });
    deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    await reducer.drainInbox('guild-1');
    expect(rest.get).toHaveBeenCalledTimes(1);
    expect(inbox.ackInbox).toHaveBeenCalledTimes(3);
  });

  it('forgets earlier events of a message that a later delete event removed', async () => {
    const { reducer, deps, rest } = setup({
      claims: [[reactionEntry({ eventId: 'r' }), deleteEntry({ eventId: 'd' })]],
    });
    deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    await reducer.drainInbox('guild-1');
    // The reaction event is no longer the latest, so it reads nothing.
    expect(rest.get).not.toHaveBeenCalled();
  });

  it('tombstones a message Discord reports as deleted', async () => {
    const { reducer, deps, rest, messages, inbox } = setup({ claims: [[reactionEntry()]] });
    deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    rest.get.mockRejectedValue(discordError(10008, 404));
    await reducer.drainInbox('guild-1');
    expect(messages.tombstone).toHaveBeenCalledWith('m1', 'c1', expect.any(Number));
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
  });

  it('waits for an older snapshot event before a reaction for an unseen message', async () => {
    const { reducer, inbox, logger } = setup({ claims: [[reactionEntry()]] });
    inbox.olderOpenSnapshot.mockResolvedValue({ nextAttemptAt: NOW + 60_000 });
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    expect(await reducer.drainInbox('guild-1')).toBe(1);
    expect(inbox.deferInbox).toHaveBeenCalledWith(
      'e2',
      expect.any(String),
      'Archive event waits for an older event of its message',
      NOW + 60_000,
    );
    expect(inbox.ackInbox).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'e2', retryAt: NOW + 60_000 }),
      'Archive event waits for an older event of its message',
    );
    vi.restoreAllMocks();
  });

  it('waits at least five seconds even when the older event is due now', async () => {
    const { reducer, inbox } = setup({ claims: [[reactionEntry()]] });
    inbox.olderOpenSnapshot.mockResolvedValue({});
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    await reducer.drainInbox('guild-1');
    expect(inbox.deferInbox.mock.calls[0]![3]).toBe(NOW + 5000);
    vi.restoreAllMocks();
  });

  it('drops a reaction for a message nothing is waiting on', async () => {
    const { reducer, inbox, rest } = setup({ claims: [[reactionEntry()]] });
    await reducer.drainInbox('guild-1');
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
    expect(rest.get).not.toHaveBeenCalled();
  });
});

describe('ArchiveInboxReducer failures', () => {
  const failingRead = (code: number, status: number) => {
    const built = setup({ claims: [[reactionEntry()]] });
    built.deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    built.rest.get.mockRejectedValue(discordError(code, status));
    return built;
  };

  it('gives a non-error read failure a message of its own', async () => {
    const built = setup({ claims: [[reactionEntry()]] });
    built.deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    built.rest.get.mockRejectedValue('plain string failure');
    await built.reducer.drainInbox('guild-1');
    expect(built.inbox.deferInbox.mock.calls[0]![2]).toBe(
      'ArchiveLiveReconcileError: plain string failure',
    );
  });

  it('does not hide a programmer error behind a retry', async () => {
    const built = setup({ claims: [[reactionEntry()]] });
    built.deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    const bug = new TypeError('x is not a function');
    built.rest.get.mockRejectedValue(bug);
    await expect(built.reducer.drainInbox('guild-1')).rejects.toBe(bug);
    expect(built.inbox.deferInbox).not.toHaveBeenCalled();
    expect(built.inbox.releaseInbox).toHaveBeenCalledWith('e2', expect.any(String), false);
  });

  it('retries an unreadable live message later, counting the attempt', async () => {
    const { reducer, inbox, logger } = failingRead(0, 400);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    await reducer.drainInbox('guild-1');
    expect(inbox.deferInbox).toHaveBeenCalledWith(
      'e2',
      expect.any(String),
      'ArchiveLiveReconcileError: Discord API error',
      NOW + 60_000,
      expect.objectContaining({ kind: 'defer', attempts: 1 }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ attempts: 1, retryAt: NOW + 60_000 }),
      'Archive event reconciliation deferred',
    );
    vi.restoreAllMocks();
  });

  it('records a coverage gap for a source that is denied and acknowledges the event', async () => {
    const { reducer, inbox, channels, state } = failingRead(50001, 403);
    state.captureVersions.set('e2', { messageId: 'm1', version: 2 });
    channels.findChannel.mockResolvedValue({
      name: 'secret',
      type: 0,
      parentId: 'cat',
      everyoneCanView: false,
    });
    await reducer.drainInbox('guild-1');
    expect(channels.upsertChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'c1',
        name: 'secret',
        type: 0,
        parentId: 'cat',
        everyoneCanView: false,
        access: 'denied',
        discovery: expect.objectContaining({ runId: 'live', gaps: ['discord-50001-forbidden'] }),
      }),
    );
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
    expect(state.dirty.settle).toHaveBeenCalledWith('m1', 2);
  });

  it('records a deleted source without a gap and without prior channel details', async () => {
    const { reducer, channels } = failingRead(10003, 404);
    await reducer.drainInbox('guild-1');
    const record = channels.upsertChannel.mock.calls[0]![0] as Record<string, unknown>;
    expect(record).toMatchObject({ access: 'deleted', discovery: { gaps: [] } });
    expect(record).not.toHaveProperty('name');
    expect(record).not.toHaveProperty('everyoneCanView');
  });

  it('acknowledges a source failure without a channel id and records no gap', async () => {
    const { reducer, inbox, channels, deps } = setup({
      claims: [[gapEntry({ channelId: undefined })]],
    });
    deps.continuity.flagGap.mockRejectedValue(discordError(50001, 403));
    await reducer.drainInbox('guild-1');
    expect(channels.upsertChannel).not.toHaveBeenCalled();
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
  });

  it('retries as a counted failure when the coverage gap cannot be recorded', async () => {
    const { reducer, inbox, channels, logger } = failingRead(50001, 403);
    const recordError = new Error('db down');
    channels.upsertChannel.mockRejectedValue(recordError);
    await reducer.drainInbox('guild-1');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ recordError }),
      'Archive live coverage gap could not be recorded',
    );
    expect(inbox.ackInbox).not.toHaveBeenCalled();
    expect(inbox.deferInbox).toHaveBeenCalledWith(
      'e2',
      expect.any(String),
      'ArchiveLiveReconcileError: Discord API error',
      expect.any(Number),
      expect.objectContaining({ attempts: 1 }),
    );
  });

  it('acknowledges a failed read that a newer event already supersedes', async () => {
    const { reducer, inbox, state, logger } = failingRead(0, 400);
    state.captureVersions.set('e2', { messageId: 'm1', version: 1 });
    state.dirty.versionOf.mockReturnValue(2);
    await reducer.drainInbox('guild-1');
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
    expect(inbox.deferInbox).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'e2' }),
      'Archive event reconciliation superseded by a newer event',
    );
  });

  it('treats a later open inbox event as superseding too', async () => {
    const { reducer, inbox } = failingRead(0, 400);
    inbox.hasNewerOpenEvent.mockResolvedValue(true);
    await reducer.drainInbox('guild-1');
    expect(inbox.ackInbox).toHaveBeenCalledOnce();
    expect(inbox.deferInbox).not.toHaveBeenCalled();
  });

  it('dead-letters an event that failed too often', async () => {
    const built = setup({ claims: [[reactionEntry({ attempts: 10 })]] });
    built.deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    built.rest.get.mockRejectedValue(discordError(0, 400));
    await built.reducer.drainInbox('guild-1');
    expect(built.inbox.deadLetterInbox).toHaveBeenCalledWith(
      'e2',
      { kind: 'claim', token: expect.any(String) },
      'ArchiveLiveReconcileError: Discord API error',
      expect.any(Number),
      expect.objectContaining({ kind: 'dead', attempts: 11 }),
    );
    expect(built.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'e2', attempts: 11 }),
      'Archive inbox event dead-lettered',
    );
  });

  it('dead-letters an event claimed too many times without an outcome', async () => {
    const { reducer, inbox, deps } = setup({
      claims: [[deleteEntry({ claims: ARCHIVE_INBOX_MAX_CLAIMS + 1, attempts: 2 })]],
    });
    await reducer.drainInbox('guild-1');
    expect(inbox.deadLetterInbox).toHaveBeenCalledWith(
      'e3',
      { kind: 'claim', token: expect.any(String) },
      'Archive inbox claim limit',
      expect.any(Number),
      { attempts: 2 },
    );
    expect(inbox.ackInbox).not.toHaveBeenCalled();
    expect(deps.ingestor.findMessage).not.toHaveBeenCalled();
  });

  it.each([
    [
      'too large',
      new ArchiveInboxOversizedError('huge'),
      'Archive inbox event exceeds memory budget',
    ],
    [
      'malformed',
      new ArchiveInboxInvalidError('huge', 'unknown kind'),
      'Archive inbox event is invalid: unknown kind',
    ],
  ])('dead-letters an event that is %s to claim and continues', async (_name, failure, reason) => {
    const { reducer, inbox, state, logger } = setup({ claims: [[deleteEntry({ eventId: 'ok' })]] });
    inbox.claimInboxBatch.mockRejectedValueOnce(failure);
    state.captureVersions.set('huge', { messageId: 'm9', version: 1 });
    expect(await reducer.drainInbox('guild-1')).toBe(2);
    expect(inbox.deadLetterInbox).toHaveBeenCalledWith(
      'huge',
      { kind: 'unclaimable' },
      reason,
      expect.any(Number),
    );
    expect(state.dirty.settle).toHaveBeenCalledWith('m9', 1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'huge' }),
      'Archive inbox event dead-lettered',
    );
    expect(inbox.ackInbox).toHaveBeenCalledWith('ok', expect.any(String));
  });

  it('rethrows a claim failure that is not about one event', async () => {
    const { reducer, inbox } = setup();
    inbox.claimInboxBatch.mockRejectedValue(new Error('db down'));
    await expect(reducer.drainInbox('guild-1')).rejects.toThrow('db down');
  });

  it('releases an event whose application crashed with its claim streak kept', async () => {
    const { reducer, inbox, deps } = setup({
      claims: [[deleteEntry({ eventId: 'a' }), deleteEntry({ eventId: 'b' })]],
    });
    deps.continuity.flagGap.mockRejectedValue(new TypeError('x is not a function'));
    inbox.claimInboxBatch.mockResolvedValueOnce([
      gapEntry({ eventId: 'a' }),
      gapEntry({ eventId: 'b' }),
    ]);
    await expect(reducer.drainInbox('guild-1')).rejects.toThrow('x is not a function');
    expect(inbox.releaseInbox).toHaveBeenCalledWith('a', expect.any(String), false);
    expect(inbox.releaseInbox).toHaveBeenCalledWith('b', expect.any(String), true);
  });

  it('releases unfinished events uncounted at shutdown instead of settling a failure', async () => {
    const built = setup({
      claims: [
        [
          reactionEntry({ eventId: 'a', messageId: 'm1' }),
          reactionEntry({ eventId: 'b', messageId: 'm2' }),
        ],
      ],
    });
    built.deps.ingestor.findMessage.mockResolvedValue(storedMessage());
    built.rest.get.mockImplementation(async () => {
      built.state.signal.abort();
      throw new Error('aborted');
    });
    await built.reducer.drainInbox('guild-1');
    expect(built.inbox.deferInbox).not.toHaveBeenCalled();
    expect(built.inbox.deadLetterInbox).not.toHaveBeenCalled();
    expect(built.inbox.releaseInbox).toHaveBeenCalledWith('a', expect.any(String), true);
    expect(built.inbox.releaseInbox).toHaveBeenCalledWith('b', expect.any(String), true);
  });

  it('stops applying a batch when the worker stops mid-way', async () => {
    const built = setup({
      claims: [[deleteEntry({ eventId: 'a' }), deleteEntry({ eventId: 'b' })]],
    });
    built.messages.tombstone.mockImplementation(async () => {
      built.ctx.stopped = true;
    });
    expect(await built.reducer.drainInbox('guild-1')).toBe(1);
    expect(built.inbox.releaseInbox).toHaveBeenCalledWith('b', expect.any(String), true);
  });
});

describe('ArchiveInboxReducer lease renewal', () => {
  it('renews the lease of unfinished events while a long event is applied', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const built = setup({
        claims: [[deleteEntry({ eventId: 'slow' }), deleteEntry({ eventId: 'next' })]],
      });
      let finish!: () => void;
      built.messages.tombstone.mockImplementationOnce(
        () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
      );
      const draining = built.reducer.drainInbox('guild-1');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(built.inbox.renewInboxBatch).toHaveBeenCalledWith(
        expect.any(String),
        ['slow', 'next'],
        expect.any(Number),
        60000,
      );
      finish();
      await draining;
    } finally {
      vi.useRealTimers();
    }
  });

  it('abandons the batch when the lease cannot be renewed', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const built = setup({
        claims: [[deleteEntry({ eventId: 'slow' }), deleteEntry({ eventId: 'next' })]],
      });
      const failure = new Error('lease lost');
      built.inbox.renewInboxBatch.mockRejectedValue(failure);
      let finish!: () => void;
      built.messages.tombstone.mockImplementationOnce(
        () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
      );
      const draining = built.reducer.drainInbox('guild-1');
      const outcome = expect(draining).rejects.toBe(failure);
      await vi.advanceTimersByTimeAsync(20_000);
      finish();
      await outcome;
      expect(built.inbox.ackInbox).not.toHaveBeenCalled();
      expect(built.inbox.releaseInbox).toHaveBeenCalledWith('slow', expect.any(String), true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ArchiveInboxReducer.drainInboxSafely', () => {
  it('logs a deferred drain once per pass and lets the scan continue', async () => {
    const { reducer, state, inbox, logger } = setup();
    const failure = new Error('db down');
    inbox.claimInboxBatch.mockRejectedValue(failure);
    await reducer.drainInboxSafely(state as never);
    await reducer.drainInboxSafely(state as never);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { guildId: 'guild-1', err: failure },
      'Archive inbox drain deferred during history scan',
    );
    reducer.beginPass(state as never);
    await reducer.drainInboxSafely(state as never);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a programmer error', new TypeError('bug'), false],
    ['a range error', new RangeError('bug'), false],
    ['a reference error', new ReferenceError('bug'), false],
    ['a failure while the worker stops', new Error('db down'), true],
  ])('rethrows %s', async (_name, failure, stopping) => {
    const { reducer, ctx, state, inbox } = setup();
    inbox.claimInboxBatch.mockImplementation(async () => {
      if (stopping) ctx.stopped = true;
      throw failure;
    });
    await expect(reducer.drainInboxSafely(state as never)).rejects.toBe(failure);
  });

  it('rethrows a failure once the guild signal is aborted', async () => {
    const { reducer, state, inbox } = setup();
    const failure = new Error('db down');
    inbox.claimInboxBatch.mockImplementation(async () => {
      state.signal.abort();
      throw failure;
    });
    await expect(reducer.drainInboxSafely(state as never)).rejects.toBe(failure);
  });
});

describe('ArchiveInboxReducer.startInboxLoop', () => {
  it('does not start a loop that is switched off, running or for a guild that is not ready', () => {
    const off = setup({ inboxLoop: false });
    off.reducer.startInboxLoop('guild-1', off.state as never);
    expect(off.state.inbox.loop).toBeUndefined();
    const notReady = setup({ ready: false });
    notReady.reducer.startInboxLoop('guild-1', notReady.state as never);
    expect(notReady.state.inbox.loop).toBeUndefined();
  });

  it('runs rounds until the guild shuts down and logs a failed round', async () => {
    const built = setup({ claims: [[deleteEntry()]] });
    const failure = new Error('db down');
    built.inbox.claimInboxBatch
      .mockResolvedValueOnce([deleteEntry()])
      .mockRejectedValueOnce(failure)
      .mockImplementation(async () => {
        built.state.signal.abort();
        return [];
      });
    built.reducer.startInboxLoop('guild-1', built.state as never);
    const first = built.state.inbox.loop;
    built.reducer.startInboxLoop('guild-1', built.state as never);
    expect(built.state.inbox.loop).toBe(first);
    await built.state.inbox.run;
    expect(built.logger.warn).toHaveBeenCalledWith(
      { guildId: 'guild-1', failures: 1, err: failure },
      'Archive inbox round failed; retrying',
    );
    expect(built.inbox.ackInbox).toHaveBeenCalledOnce();
  });

  it('logs a programmer error in a round at error level', async () => {
    const built = setup();
    const failure = new TypeError('bug');
    built.inbox.claimInboxBatch.mockRejectedValueOnce(failure).mockImplementation(async () => {
      built.state.signal.abort();
      return [];
    });
    built.reducer.startInboxLoop('guild-1', built.state as never);
    await built.state.inbox.run;
    expect(built.logger.error).toHaveBeenCalledWith(
      { guildId: 'guild-1', failures: 1, err: failure },
      'Archive inbox round failed; retrying',
    );
  });
});
