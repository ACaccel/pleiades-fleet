/** msg-archive worker integration: Live capture filters, run resumption caps, failure counting and dead letters. */
import { ARCHIVE_PERIODIC_RETRY_DELAY_MS } from '../../../src/core/archive/schedule';
import { MongoArchiveScheduleRepo } from '../../../src/persistence/repositories/archive-schedule.repo';
import type * as StorageModule from '../../../src/infra/archive/storage-usage';
import { type Client } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { archiveControlFor } from '../../helpers/archive-control';
import { ARCHIVE_LIMITS } from '../../../src/core/archive/limits';
import { ArchiveCapacityError } from '../../../src/core/archive/errors';
import {
  ArchivePolicySchema,
  INTERACTION_RECORD_EXCLUDED_FIELDS,
} from '../../../src/core/archive/policy';
import { withFreshConnection } from '../helpers/mongo';
import { type StoredMessage } from '../../helpers/archive-worker-fixture';
import { collectChannels } from '../../../src/plugins/message-backup/internal/collect-channels';
import {
  rawMessage,
  fixture,
  runs,
  inventory,
  type Db,
  checkpointOf,
  advanceClock,
  failingHistory,
} from '../../helpers/archive-worker-integration';

vi.mock('../../../src/plugins/message-backup/internal/collect-channels', () => ({
  collectChannels: vi.fn(),
}));
vi.mock('../../../src/infra/archive/storage-usage', async (original) => {
  const actual = await original<typeof StorageModule>();
  return {
    ...actual,
    ArchiveStorageSampler: class {
      public async sample() {
        return {
          usedBytes: 0,
          availableBytes: 200_000_000_000,
          measuredAt: Date.now(),
          roots: ['/test'],
        };
      }
    },
  };
});

describe('msg-archive worker capture and failure handling', () => {
  it('keeps only the interaction record of an unlisted bot reply and nothing of other bot messages', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const bot = { id: '1000', username: 'app', bot: true };
      const reply = {
        ...rawMessage(),
        author: bot,
        application_id: '1000',
        type: 20,
        content: 'reply body',
        embeds: [{ description: 'reply embed' }],
        edited_timestamp: null,
        interaction_metadata: { id: '900', type: 2, user: { id: '2000', username: 'member' } },
      };
      const { worker, client } = fixture(manager);
      vi.mocked(client.rest.get).mockImplementation(async (route) =>
        String(route).endsWith('/messages')
          ? [reply, { ...rawMessage(), id: '102', author: bot, content: 'plain bot message' }]
          : reply,
      );
      try {
        await worker.periodic('1');
        expect(await connection.collection<StoredMessage>('messages').countDocuments()).toBe(1);
        const record = await connection
          .collection<StoredMessage>('messages')
          .findOne({ _id: '101' });
        expect(record).toEqual({
          _id: '101',
          schemaVersion: 3,
          channelId: '10',
          createdTimestamp: Date.parse(rawMessage().timestamp),
          observedAt: expect.any(Number),
          author: { id: '1000', username: 'app', bot: true },
          applicationId: '1000',
          interactionMetadata: { id: '900', type: 2, user: { id: '2000', username: 'member' } },
          type: 20,
          excludedFields: [...INTERACTION_RECORD_EXCLUDED_FIELDS],
          policy: { version: '1', reason: 'interaction-record' },
        });
        // Editing the reply keeps it a record: no content and no edit history.
        await worker.capture({
          eventId: 'reply-edit',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'snapshot',
          observedAt: Date.now(),
          raw: { ...reply, content: 'edited reply', edited_timestamp: new Date().toISOString() },
        });
        await worker.drainInbox('1');
        const edited = await connection
          .collection<StoredMessage>('messages')
          .findOne({ _id: '101' });
        expect(edited).not.toHaveProperty('content');
        expect(edited).not.toHaveProperty('editHistory');
        expect(edited).not.toHaveProperty('reactionsStaleAt');
        expect(await connection.collection('archive_reactions').countDocuments()).toBe(0);
      } finally {
        await worker.stop();
      }
    }));
  it('drops even the interaction record of a bot an exclude rule names', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const reply = {
        ...rawMessage(),
        author: { id: '1000', username: 'app', bot: true },
        webhook_id: '1000',
        interaction_metadata: { id: '900', type: 2, user: { id: '2000' } },
      };
      const { worker } = fixture(
        manager,
        () => reply,
        undefined,
        {},
        {
          policy: ArchivePolicySchema.parse({
            guildIds: ['1'],
            bots: [{ ruleId: 'quiet', sourceId: '1000', action: 'exclude' }],
          }),
        },
      );
      try {
        await worker.periodic('1');
        expect(await connection.collection<StoredMessage>('messages').countDocuments()).toBe(0);
      } finally {
        await worker.stop();
      }
    }));
  it('keeps failed live reconciliation pending without blocking later deletes', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const { worker, client } = fixture(manager);
      vi.mocked(client.rest.get).mockRejectedValue(new Error('temporary REST failure'));
      try {
        await worker.capture({
          eventId: 'snapshot:1',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'snapshot',
          observedAt: 100,
          raw: rawMessage(),
        });
        await worker.capture({
          eventId: 'delete:2',
          guildId: '1',
          channelId: '10',
          messageId: '102',
          kind: 'delete',
          bulk: false,
          observedAt: 200,
        });
        await worker.drainInbox('1');
        expect(
          (await connection.collection<StoredMessage>('messages').findOne({ _id: '101' }))?.content,
        ).toBe('hello');
        expect(
          (await connection.collection<StoredMessage>('messages').findOne({ _id: '102' }))
            ?.deletedAt,
        ).toBeDefined();
        const pending = await connection
          .collection('archive_inbox')
          .findOne({ eventId: 'snapshot:1' });
        expect(pending?.state).toBe('pending');
        expect(pending?.nextAttemptAt).toBeGreaterThan(Date.now());
      } finally {
        await worker.stop();
      }
    }));

  it('records live edits once in the edit history, whatever order or repetition they arrive in', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const base = Date.now() - 10_000;
      const versions = [
        { content: 'A', edited_timestamp: null },
        { content: 'B', edited_timestamp: new Date(base + 1000).toISOString() },
        { content: 'C', edited_timestamp: new Date(base + 2000).toISOString() },
      ];
      let current = versions[0]!;
      const { worker } = fixture(manager, () => ({ ...rawMessage(), ...current }));
      const capture = (eventId: string, index: number, observedAt: number) =>
        worker.capture({
          eventId,
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'snapshot',
          observedAt,
          raw: { ...rawMessage(), ...versions[index]! },
        });
      try {
        for (const [index, version] of versions.entries()) {
          current = version;
          await capture(`version:${index}`, index, base + index * 1000 + 1);
          await worker.drainInbox('1');
        }
        // A redelivered older edit and a replay of the latest one change nothing.
        await capture('version:1', 1, base + 1001);
        await capture('version:2', 2, base + 2001);
        await worker.drainInbox('1');
        const stored = await connection
          .collection<StoredMessage>('messages')
          .findOne({ _id: '101' });
        expect(stored?.content).toBe('C');
        expect(
          (stored?.editHistory as { content: string; editedTimestamp: number | null }[]).map(
            (entry) => [entry.content, entry.editedTimestamp],
          ),
        ).toEqual([
          ['A', null],
          ['B', base + 1000],
        ]);
      } finally {
        await worker.stop();
      }
    }));

  it('keeps no bot content in the inbox for an empty bot allowlist', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const { worker } = fixture(manager);
      try {
        await worker.capture({
          eventId: 'excluded:1',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'snapshot',
          observedAt: Date.now(),
          raw: {
            ...rawMessage(),
            author: { id: '1000', username: 'bot', bot: true },
            content: 'excluded body',
            embeds: [{ description: 'excluded embed' }],
          },
        });
        const pending = await connection
          .collection('archive_inbox')
          .findOne({ eventId: 'excluded:1' });
        expect(pending?.payload.snapshot.author).toEqual({
          id: '1000',
          username: 'bot',
          bot: true,
        });
        expect(pending?.payload.snapshot).not.toHaveProperty('content');
        expect(pending?.payload.snapshot).not.toHaveProperty('embeds');
        await worker.drainInbox('1');
        expect(await connection.collection<StoredMessage>('messages').countDocuments()).toBe(0);
      } finally {
        await worker.stop();
      }
    }));
  it('completes a pass with a hidden channel as a known gap and then advances incrementally', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      inventory(
        [{ id: '10', name: 'room' }],
        [{ pass: 'history', channelId: '11', reason: 'missing-view-channel' }],
        [{ id: '11', name: 'hidden' }],
      );
      try {
        await worker.periodic('1');
        const first = await runs(connection).findOne({ _id: 'current' });
        expect(first).toMatchObject({
          status: 'complete',
          full: true,
          result: { issues: [], gaps: ['11: missing-view-channel'] },
          progress: { state: 'complete', gaps: [{ sourceId: '11', reason: 'permission' }] },
        });
        expect(
          await connection.collection('archive_channels').findOne({ channelId: '11' }),
        ).toMatchObject({ access: 'denied' });
        await advanceClock(first!.cutoff);
        await worker.periodic('1');
        const second = await runs(connection).findOne({ _id: 'current' });
        expect(second).toMatchObject({
          status: 'complete',
          full: false,
          result: { issues: [], gaps: ['11: missing-view-channel'] },
        });
        expect(second!.runId).not.toBe(first!.runId);
        expect(second!.cutoff).toBeGreaterThan(first!.cutoff);
        const checkpoint = await checkpointOf(connection, '10');
        expect(checkpoint).toMatchObject({ runId: second!.runId, complete: true });
        // Incremental passes stop at the previous completed watermark.
        expect(checkpoint?.['lower']).toBeTypeOf('string');
      } finally {
        await worker.stop();
      }
    }));

  it('resumes a blocked run at most three times, then closes it and retries only unfinished sources', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      inventory([
        { id: '10', name: 'room' },
        { id: '20', name: 'other' },
      ]);
      await worker.initialize('1');
      await connection
        .collection('fetches')
        .insertOne({ channelID: '10', channel: 'room', lastMessageID: '50' });
      const history = failingHistory(client);
      try {
        await worker.periodic('1');
        const blocked = await runs(connection).findOne({ _id: 'current' });
        expect(blocked).toMatchObject({ status: 'partial', full: true, blockedPasses: 1 });
        for (let resume = 1; resume <= 3; resume += 1) {
          await worker.periodic('1');
          expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
            runId: blocked!.runId,
            cutoff: blocked!.cutoff,
            status: 'partial',
            blockedPasses: resume + 1,
          });
        }
        history.failing = false;
        await advanceClock(blocked!.cutoff);
        await worker.periodic('1');
        const next = await runs(connection).findOne({ _id: 'current' });
        expect(next).toMatchObject({ status: 'complete', full: false, fullChannelIds: ['10'] });
        expect(next!.runId).not.toBe(blocked!.runId);
        expect(next!.cutoff).toBeGreaterThan(blocked!.cutoff);
        // The unfinished source is scanned fully; the completed one only incrementally.
        expect(await checkpointOf(connection, '10')).toMatchObject({
          runId: next!.runId,
          complete: true,
        });
        expect((await checkpointOf(connection, '10'))?.['lower']).toBeUndefined();
        expect(await checkpointOf(connection, '20')).toMatchObject({
          runId: next!.runId,
          complete: true,
        });
        expect((await checkpointOf(connection, '20'))?.['lower']).toBeTypeOf('string');
      } finally {
        await worker.stop();
      }
    }));

  it('carries only unfinished readable or unknown sources from a closed incremental run', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      inventory(
        [
          { id: '10', name: 'room' },
          { id: '20', name: 'other' },
        ],
        [{ pass: 'history', channelId: '40', reason: 'missing-view-channel' }],
        [
          { id: '30', name: 'unresolved' },
          { id: '40', name: 'hidden' },
        ],
      );
      const history = failingHistory(client, false);
      try {
        await worker.periodic('1');
        history.failing = true;
        await worker.periodic('1');
        const closed = await runs(connection).findOne({ _id: 'current' });
        expect(closed).toMatchObject({ status: 'partial', full: false, blockedPasses: 1 });
        expect(
          await connection.collection('archive_channels').findOne({ channelId: '30' }),
        ).toMatchObject({ access: 'unknown' });
        await runs(connection).updateOne(
          { _id: 'current' },
          { $set: { blockedPasses: 4, fullChannelIds: ['10', '20', '30', '40'] } },
        );
        history.failing = false;
        await worker.periodic('1');
        const next = await runs(connection).findOne({ _id: 'current' });
        expect(next!.runId).not.toBe(closed!.runId);
        expect(next).toMatchObject({ full: false });
        // 20 finished in the closed run and 40 is denied; both scan incrementally.
        expect([...(next!.fullChannelIds ?? [])].sort()).toEqual(['10', '30']);
      } finally {
        await worker.stop();
      }
    }));

  it.each([
    { cause: 'unknown source', expectedFull: true },
    { cause: 'Gateway gap', expectedFull: true },
    { cause: 'none', expectedFull: false },
  ] as const)(
    'keeps a full reconciliation required after closing a full run ($cause)',
    async ({ cause, expectedFull }) =>
      withFreshConnection(async (connection) => {
        const { worker, client } = fixture(new StaticConnectionManager(connection));
        inventory(
          [{ id: '10', name: 'room' }],
          [],
          cause === 'unknown source' ? [{ id: '30', name: 'unresolved' }] : [],
        );
        const history = failingHistory(client);
        try {
          await worker.periodic('1');
          await runs(connection).updateOne({ _id: 'current' }, { $set: { blockedPasses: 4 } });
          if (cause === 'Gateway gap') await worker.markGap('test gap');
          history.failing = false;
          await worker.periodic('1');
          const next = await runs(connection).findOne({ _id: 'current' });
          expect(next).toMatchObject({ full: expectedFull, blockedPasses: 0 });
          if (expectedFull) expect(next).not.toHaveProperty('fullChannelIds');
          else expect(next).toMatchObject({ fullChannelIds: ['10'] });
        } finally {
          await worker.stop();
        }
      }),
  );

  it.each([
    { run: 'incremental', warmup: true },
    { run: 'full', warmup: false },
  ] as const)(
    'does not force a full pass after resuming a $run run in the same worker',
    async ({ warmup }) =>
      withFreshConnection(async (connection) => {
        const { worker, client } = fixture(new StaticConnectionManager(connection));
        const history = failingHistory(client, false);
        try {
          if (warmup) await worker.periodic('1');
          history.failing = true;
          await worker.periodic('1');
          const blocked = await runs(connection).findOne({ _id: 'current' });
          expect(blocked).toMatchObject({ status: 'partial', full: !warmup });
          history.failing = false;
          await worker.periodic('1');
          expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
            runId: blocked!.runId,
            status: 'complete',
          });
          await worker.periodic('1');
          const next = await runs(connection).findOne({ _id: 'current' });
          expect(next!.runId).not.toBe(blocked!.runId);
          expect(next).toMatchObject({ full: false });
        } finally {
          await worker.stop();
        }
      }),
  );

  it('does not count interrupted passes toward the resume cap', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      try {
        await worker.periodic('1', async () => false);
        const paused = await runs(connection).findOne({ _id: 'current' });
        expect(paused).toMatchObject({
          status: 'partial',
          blockedPasses: 0,
          consecutiveFailures: 0,
        });
        await worker.periodic('1', async () => false);
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          runId: paused!.runId,
          blockedPasses: 0,
        });
      } finally {
        await worker.stop();
      }
    }));

  it.each([
    { observed: 'after', status: 'complete', pendingEvents: 0, liveBacklog: 1 },
    { observed: 'at', status: 'partial', pendingEvents: 1, liveBacklog: 0 },
    { observed: 'before', status: 'partial', pendingEvents: 1, liveBacklog: 0 },
  ] as const)(
    'judges completion only by inbox events observed by the cutoff ($observed)',
    async ({ observed, status, pendingEvents, liveBacklog }) =>
      withFreshConnection(async (connection) => {
        const { worker, client } = fixture(new StaticConnectionManager(connection));
        await worker.initialize('1');
        const deferred = (observedAt: number) =>
          connection.collection('archive_inbox').insertOne({
            eventId: `deferred:${observed}`,
            kind: 'delete',
            bulk: false,
            channelId: '10',
            messageId: '105',
            payload: {},
            observedAt,
            state: 'pending',
            attempts: 1,
            nextAttemptAt: Date.now() + 3_600_000,
          });
        if (observed === 'before') await deferred(Date.now() - 1000);
        let inserted = observed === 'before';
        const get = vi.mocked(client.rest.get).getMockImplementation()!;
        vi.mocked(client.rest.get).mockImplementation(async (route, options) => {
          if (!inserted && route === '/channels/10/messages') {
            inserted = true;
            const cutoff = (await runs(connection).findOne({ _id: 'current' }))!.cutoff;
            await deferred(observed === 'at' ? cutoff : cutoff + 1000);
          }
          return get(route, options);
        });
        try {
          await worker.periodic('1');
          const run = await runs(connection).findOne({ _id: 'current' });
          expect(run).toMatchObject({
            status,
            result: { counts: { pendingEvents, liveBacklog } },
            progress: { live: { pending: liveBacklog } },
          });
          const issues = (run?.result?.['issues'] ?? []) as string[];
          expect(issues.some((issue) => issue.includes('before the cutoff'))).toBe(
            observed !== 'after',
          );
        } finally {
          await worker.stop();
        }
      }),
  );

  it('logs inbox drain failures inside history hooks once without failing the source', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client, logger } = fixture(new StaticConnectionManager(connection));
      const page = Array.from({ length: 30 }, (_, index) => ({
        ...rawMessage(),
        id: String(1000 + index),
      }));
      vi.mocked(client.rest.get).mockImplementation(async (route) =>
        route === '/channels/10/messages' ? page : rawMessage(),
      );
      const warn = vi.spyOn(logger, 'warn');
      const state = await worker.initialize('1');
      // The pass-level drain before the scan finds an empty inbox; every later read fails.
      const claim = vi
        .spyOn(state.repos.inbox, 'claimInboxBatch')
        .mockResolvedValueOnce([])
        .mockRejectedValue(new Error('inbox unavailable'));
      try {
        await worker.periodic('1');
        expect(claim.mock.calls.length).toBeGreaterThan(1);
        expect(
          warn.mock.calls.filter(
            (call: readonly unknown[]) =>
              call[1] === 'Archive inbox drain deferred during history scan',
          ),
        ).toHaveLength(1);
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          result: { issues: [] },
        });
        expect(await connection.collection<StoredMessage>('messages').countDocuments()).toBe(30);
      } finally {
        claim.mockRestore();
        await worker.stop();
      }
    }));

  it('schedules a thrown pass with exponential backoff without counting it toward the cap', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const store = new MongoArchiveScheduleRepo(connection, 3_600_000);
      await store.update({ enabled: true });
      (client.guilds as unknown as { fetch: () => Promise<never> }).fetch = async () => {
        throw new Error('guild unavailable');
      };
      try {
        for (const [failures, delay] of [
          [1, ARCHIVE_PERIODIC_RETRY_DELAY_MS],
          [2, ARCHIVE_PERIODIC_RETRY_DELAY_MS * 2],
          [3, ARCHIVE_PERIODIC_RETRY_DELAY_MS * 4],
        ] as const) {
          await connection
            .collection('archive_schedule')
            .updateOne({ _id: 'current' as never }, { $set: { nextRunAt: 0 } });
          const before = Date.now();
          await expect(worker.scheduledPeriodic('1', 3_600_000)).rejects.toThrow(
            'guild unavailable',
          );
          const after = Date.now();
          expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
            status: 'partial',
            blockedPasses: 0,
            consecutiveFailures: failures,
          });
          const { nextRunAt, running } = await store.read();
          expect(running).toBe(false);
          expect(nextRunAt).toBeGreaterThanOrEqual(before + delay);
          expect(nextRunAt).toBeLessThanOrEqual(after + delay);
        }
      } finally {
        await worker.stop();
      }
    }));

  it('schedules a pass that reached its end with blocking failures after the full interval', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const store = new MongoArchiveScheduleRepo(connection, 3_600_000);
      await store.update({ enabled: true });
      vi.mocked(client.rest.get).mockRejectedValue(new Error('temporary history failure'));
      try {
        const before = Date.now();
        await worker.scheduledPeriodic('1', 3_600_000);
        const after = Date.now();
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'partial',
          blockedPasses: 1,
          consecutiveFailures: 0,
        });
        const { nextRunAt } = await store.read();
        expect(nextRunAt).toBeGreaterThanOrEqual(before + 3_600_000);
        expect(nextRunAt).toBeLessThanOrEqual(after + 3_600_000);
      } finally {
        await worker.stop();
      }
    }));
  it('does not treat dirty-table eviction from heavy live capture as a Gateway gap', async () =>
    withFreshConnection(async (connection) => {
      const maxPendingEvents = 5;
      const { worker } = fixture(new StaticConnectionManager(connection), rawMessage, undefined, {
        max_pending_events: maxPendingEvents,
      });
      const total = maxPendingEvents * 10 + 100;
      // Capture during the scan's discovery, before its history reads start.
      const discover = vi.mocked(collectChannels).getMockImplementation()!;
      let captured = false;
      vi.mocked(collectChannels).mockImplementationOnce(async (...args) => {
        captured = true;
        for (let index = 0; index < total; index += 1)
          await worker.capture({
            eventId: `flood:${index}`,
            guildId: '1',
            channelId: '10',
            messageId: String(5000 + index),
            kind: 'delete',
            bulk: false,
            observedAt: Date.now(),
          });
        return discover(...args);
      });
      try {
        const state = await worker.initialize('1');
        await worker.periodic('1');
        expect(captured).toBe(true);
        const run = await runs(connection).findOne({ _id: 'current' });
        expect(run).toMatchObject({ status: 'complete', result: { issues: [] } });
        expect(JSON.stringify(run?.result)).not.toContain('Gateway gap');
        expect(state.continuity.gapVersion).toBe(0);
        expect(state.dirty.size).toBeLessThanOrEqual(maxPendingEvents * 10);
        // Acknowledged events leave the dirty table once no reader needs them.
        while ((await connection.collection('archive_inbox').countDocuments()) > 0)
          await worker.drainInbox('1');
        expect(state.dirty.size).toBe(0);
        expect(state.captureVersions.size).toBe(0);
      } finally {
        await worker.stop();
      }
    }));

  const liveSnapshot = (eventId: string, messageId = '101') => ({
    eventId,
    guildId: '1',
    channelId: '10',
    messageId,
    kind: 'snapshot' as const,
    observedAt: Date.now(),
    raw: { ...rawMessage(), id: messageId },
  });
  const discordError = (code: number, status: number) =>
    Object.assign(new Error(`Discord API error ${code}`), { code, status });

  const inboxOf = (connection: Db) => connection.collection('archive_inbox');
  const edit = async (connection: Db, eventId: string, fields: Record<string, unknown>) => {
    await inboxOf(connection).updateOne({ eventId }, { $set: fields });
  };
  const seedChannel = (connection: Db) =>
    connection
      .collection('archive_channels')
      .insertOne({ channelId: '10', name: 'room', type: 0, observedAt: 1, access: 'readable' });
  /** Live reconciliation of message 105 fails with `error`; history reads still succeed. */
  const failingReconcile = (client: Client, error: unknown) => {
    const get = vi.mocked(client.rest.get).getMockImplementation()!;
    vi.mocked(client.rest.get).mockImplementation(async (route, options) => {
      if (route === '/channels/10/messages/105') throw error;
      return get(route, options);
    });
  };

  it.each([
    { name: '10008', error: discordError(10008, 404), outcome: 'tombstoned', gaps: [] },
    { name: '10003', error: discordError(10003, 404), outcome: 'deleted', gaps: [] },
    {
      name: '50001',
      error: discordError(50001, 403),
      outcome: 'denied',
      gaps: ['discord-50001-forbidden'],
    },
    {
      name: '50013',
      error: discordError(50013, 403),
      outcome: 'denied',
      gaps: ['discord-50013-forbidden'],
    },
    {
      name: '403',
      error: discordError(40333, 403),
      outcome: 'denied',
      gaps: ['discord-40333-forbidden'],
    },
    {
      name: 'capacity',
      error: new ArchiveCapacityError('Archive capture blocked: storage headroom exhausted'),
      outcome: 'capacity',
      gaps: [],
    },
    { name: 'other', error: new Error('temporary REST failure'), outcome: 'retry', gaps: [] },
  ] as const)(
    'routes a failed live reconciliation by cause ($name)',
    async ({ error, outcome, gaps }) =>
      withFreshConnection(async (connection) => {
        const { worker, client } = fixture(new StaticConnectionManager(connection));
        vi.mocked(client.rest.get).mockRejectedValue(error);
        try {
          const state = await worker.initialize('1');
          await seedChannel(connection);
          await worker.capture(liveSnapshot('live:1'));
          const before = Date.now();
          await worker.drainInbox('1');
          const event = await inboxOf(connection).findOne({ eventId: 'live:1' });
          const channel = await connection
            .collection('archive_channels')
            .findOne({ channelId: '10' });
          const message = await connection
            .collection<StoredMessage>('messages')
            .findOne({ _id: '101' });
          if (outcome === 'tombstoned') {
            expect(event).toBeNull();
            expect(message?.deletedAt).toBeDefined();
          } else if (outcome === 'deleted' || outcome === 'denied') {
            // Terminal: the gap is recorded on the source and the event is acknowledged.
            expect(event).toBeNull();
            expect(message?.content).toBe('hello');
            expect(channel).toMatchObject({
              name: 'room',
              type: 0,
              access: outcome,
              discovery: { runId: 'live', gaps },
            });
          } else {
            expect(channel).toMatchObject({ access: 'readable' });
            expect(event).toMatchObject({
              state: 'pending',
              attempts: outcome === 'capacity' ? 0 : 1,
              claims: 0,
              lastError: expect.stringContaining(error.message),
            });
            if (outcome === 'capacity') expect(event).not.toHaveProperty('firstFailedAt');
            else expect(event?.['firstFailedAt']).toBeGreaterThanOrEqual(before);
            const delay = outcome === 'capacity' ? 300_000 : 60_000;
            expect(event?.['nextAttemptAt']).toBeGreaterThanOrEqual(before + delay);
            expect(event?.['nextAttemptAt']).toBeLessThanOrEqual(Date.now() + delay);
          }
          // Retired events leave no dirty entry behind; deferred ones keep theirs.
          const retired = outcome !== 'capacity' && outcome !== 'retry';
          expect(state.captureVersions.size).toBe(retired ? 0 : 1);
          expect(state.dirty.size).toBe(retired ? 0 : 1);
          expect(state.dirty.held).toEqual({ reads: 0, pins: 0, settled: 0 });
        } finally {
          await worker.stop();
        }
      }),
  );

  it('classifies a failed reaction refresh by the Discord error behind it', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      vi.mocked(client.rest.get).mockImplementation(async (route) => {
        if (String(route).includes('/reactions/')) throw discordError(50013, 403);
        return {
          ...rawMessage(),
          reactions: [{ emoji: { name: 'x' }, count: 1, count_details: { normal: 1, burst: 0 } }],
        };
      });
      try {
        await worker.initialize('1');
        await seedChannel(connection);
        await worker.capture(liveSnapshot('live:1'));
        await worker.drainInbox('1');
        expect(await inboxOf(connection).findOne({ eventId: 'live:1' })).toBeNull();
        expect(
          await connection.collection('archive_channels').findOne({ channelId: '10' }),
        ).toMatchObject({ access: 'denied', discovery: { gaps: ['discord-50013-forbidden'] } });
      } finally {
        await worker.stop();
      }
    }));

  it('retries a coverage gap that could not be recorded as a counted failure', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      vi.mocked(client.rest.get).mockRejectedValue(discordError(50001, 403));
      try {
        const state = await worker.initialize('1');
        await seedChannel(connection);
        vi.spyOn(state.repos.channels, 'upsertChannel').mockRejectedValueOnce(
          new Error('write failed'),
        );
        await worker.capture(liveSnapshot('live:1'));
        await worker.drainInbox('1');
        expect(await inboxOf(connection).findOne({ eventId: 'live:1' })).toMatchObject({
          state: 'pending',
          attempts: 1,
        });
        expect(
          await connection.collection('archive_channels').findOne({ channelId: '10' }),
        ).toMatchObject({ access: 'readable' });
      } finally {
        await worker.stop();
      }
    }));

  it('propagates programmer errors uncounted and dead-letters an event that keeps crashing', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client, logger } = fixture(new StaticConnectionManager(connection));
      vi.mocked(client.rest.get).mockRejectedValue(new TypeError('raw.id is not a function'));
      const error = vi.spyOn(logger, 'error');
      try {
        await worker.initialize('1');
        await worker.capture(liveSnapshot('live:1'));
        await expect(worker.drainInbox('1')).rejects.toThrow(TypeError);
        // The claim streak stays, so the crash cannot repeat forever.
        expect(await inboxOf(connection).findOne({ eventId: 'live:1' })).toMatchObject({
          state: 'pending',
          attempts: 0,
          claims: 1,
        });
        for (let round = 2; round <= 50; round += 1)
          await expect(worker.drainInbox('1')).rejects.toThrow(TypeError);
        await worker.drainInbox('1');
        expect(await inboxOf(connection).findOne({ eventId: 'live:1' })).toMatchObject({
          state: 'dead',
          lastError: 'Archive inbox claim limit',
        });
        expect(error).toHaveBeenCalledWith(
          expect.objectContaining({ eventId: 'live:1' }),
          'Archive inbox event dead-lettered',
        );
      } finally {
        await worker.stop();
      }
    }));

  it.each(['capture', 'inbox'] as const)(
    'acknowledges a failed reconciliation superseded by a newer %s event uncounted',
    async (newer) =>
      withFreshConnection(async (connection) => {
        const { worker, client } = fixture(new StaticConnectionManager(connection));
        const get = vi.mocked(client.rest.get).getMockImplementation()!;
        let failed = false;
        vi.mocked(client.rest.get).mockImplementation(async (route, options) => {
          if (route === '/channels/10/messages/105' && !failed) {
            failed = true;
            if (newer === 'capture') await worker.capture(liveSnapshot('newer', '105'));
            else
              await inboxOf(connection).insertOne({
                eventId: 'newer',
                kind: 'snapshot',
                channelId: '10',
                messageId: '105',
                payload: {},
                observedAt: Date.now() + 1000,
                state: 'pending',
                attempts: 0,
                nextAttemptAt: Date.now() + 3_600_000,
              });
            throw new Error('temporary REST failure');
          }
          return get(route, options);
        });
        try {
          const state = await worker.initialize('1');
          await worker.capture({ ...liveSnapshot('older', '105'), observedAt: Date.now() - 1000 });
          await worker.drainInbox('1');
          expect(failed).toBe(true);
          expect(await inboxOf(connection).findOne({ eventId: 'older' })).toBeNull();
          if (newer === 'capture') {
            // The newer event was reconciled in the same drain.
            expect(await inboxOf(connection).countDocuments()).toBe(0);
            expect(state.dirty.size).toBe(0);
          } else
            expect(await inboxOf(connection).findOne({ eventId: 'newer' })).toMatchObject({
              attempts: 0,
            });
          expect(state.captureVersions.has('older')).toBe(false);
        } finally {
          await worker.stop();
        }
      }),
  );

  it('retries transient failures uncounted and dead-letters them a day after the first', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      failingReconcile(client, discordError(0, 503));
      try {
        const state = await worker.initialize('1');
        await worker.capture(liveSnapshot('flaky', '105'));
        const before = Date.now();
        await worker.drainInbox('1');
        const event = await inboxOf(connection).findOne({ eventId: 'flaky' });
        expect(event).toMatchObject({ state: 'pending', attempts: 0 });
        expect(event?.['firstFailedAt']).toBeGreaterThanOrEqual(before);
        expect(event?.['nextAttemptAt']).toBeGreaterThanOrEqual(before + 60_000);
        await edit(connection, 'flaky', {
          nextAttemptAt: 0,
          firstFailedAt: Date.now() - 86_400_000,
        });
        await worker.drainInbox('1');
        expect(await inboxOf(connection).findOne({ eventId: 'flaky' })).toMatchObject({
          state: 'dead',
          attempts: 0,
        });
        expect(state.captureVersions.size).toBe(0);
        expect(state.dirty.size).toBe(0);
      } finally {
        await worker.stop();
      }
    }));

  it.each([
    { claims: 49, state: null },
    { claims: 50, state: 'dead' },
  ] as const)(
    'dead-letters an event whose claims never reached an outcome (claims=$claims)',
    async ({ claims, state }) =>
      withFreshConnection(async (connection) => {
        const { worker } = fixture(new StaticConnectionManager(connection));
        try {
          await worker.initialize('1');
          await inboxOf(connection).insertOne({
            eventId: 'crashy',
            kind: 'delete',
            bulk: false,
            channelId: '10',
            messageId: '105',
            payload: {},
            observedAt: Date.now(),
            state: 'pending',
            attempts: 0,
            claims,
          });
          await worker.drainInbox('1');
          const event = await inboxOf(connection).findOne({ eventId: 'crashy' });
          if (state === null) expect(event).toBeNull();
          else
            expect(event).toMatchObject({
              state,
              claims: claims + 1,
              lastError: 'Archive inbox claim limit',
            });
        } finally {
          await worker.stop();
        }
      }),
  );

  it('backs off counted failures, dead-letters after ten and traces the source into the next run', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const control = await archiveControlFor(connection);
      try {
        const state = await worker.initialize('1');
        // A first full pass makes the following runs incremental.
        await worker.periodic('1');
        failingReconcile(client, new Error('poison event'));
        await worker.capture(liveSnapshot('poison', '105'));
        for (const attempts of [1, 2, 3]) {
          const before = Date.now();
          await worker.drainInbox('1');
          const event = await inboxOf(connection).findOne({ eventId: 'poison' });
          expect(event).toMatchObject({ state: 'pending', attempts });
          expect(event?.['nextAttemptAt']).toBeGreaterThanOrEqual(
            before + 60_000 * 2 ** (attempts - 1),
          );
          await edit(connection, 'poison', { nextAttemptAt: 0 });
        }
        // The tenth counted failure still retries, at the one-hour cap.
        await edit(connection, 'poison', { attempts: 9 });
        let before = Date.now();
        await worker.drainInbox('1');
        const tenth = await inboxOf(connection).findOne({ eventId: 'poison' });
        expect(tenth).toMatchObject({ state: 'pending', attempts: 10 });
        expect(tenth?.['nextAttemptAt']).toBeGreaterThanOrEqual(before + 3_600_000);
        await edit(connection, 'poison', { nextAttemptAt: 0 });
        await worker.drainInbox('1');
        const dead = await inboxOf(connection).findOne({ eventId: 'poison' });
        expect(dead).toMatchObject({
          state: 'dead',
          attempts: 11,
          lastError: expect.stringContaining('poison event'),
        });
        expect(dead?.['deadAt']).toBeInstanceOf(Date);
        expect(state.captureVersions.size).toBe(0);
        await inboxOf(connection).insertOne({
          eventId: 'waiting',
          kind: 'delete',
          bulk: false,
          channelId: '10',
          messageId: '106',
          payload: {},
          observedAt: Date.now() + 3_600_000,
          state: 'pending',
          attempts: 0,
          nextAttemptAt: Date.now() + 3_600_000,
        });
        expect(await control.deadLetterCount()).toBe(1);
        // The dead event was observed before the next cutoff, yet it no longer blocks;
        // its source is rescanned fully and reported as a known gap once.
        before = Date.now();
        await worker.periodic('1');
        const run = await runs(connection).findOne({ _id: 'current' });
        expect(run).toMatchObject({
          status: 'complete',
          full: false,
          fullChannelIds: ['10'],
          result: {
            issues: [],
            gaps: ['10: live-event-dead-lettered'],
            counts: { pendingEvents: 0, deadLetters: 1 },
          },
        });
        expect(await inboxOf(connection).findOne({ eventId: 'poison' })).toMatchObject({
          state: 'dead',
          tracedRunId: run?.runId,
        });
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          result: { gaps: [], counts: { deadLetters: 0 } },
        });
        expect(await runs(connection).findOne({ _id: 'current' })).not.toHaveProperty(
          'fullChannelIds',
        );
      } finally {
        await worker.stop();
      }
    }));

  it('releases evidence pins as each source completes and leaves no tracker state behind', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const snowflake = (ms: number) => String((BigInt(ms) - 1420070400000n) << 22n);
      const newer = snowflake(Date.now() - 60_000);
      // Older than the overlap window: fetched again by an incremental pass, never consumed.
      const older = snowflake(Date.now() - 3 * 3_600_000);
      vi.mocked(client.rest.get).mockImplementation(async (route) =>
        route === '/channels/10/messages'
          ? [
              { ...rawMessage(), id: newer },
              { ...rawMessage(), id: older },
            ]
          : rawMessage(),
      );
      try {
        const state = await worker.initialize('1');
        await worker.periodic('1');
        const pins: number[] = [];
        await worker.capture({
          eventId: 'live-delete',
          guildId: '1',
          channelId: '10',
          messageId: '105',
          kind: 'delete',
          bulk: false,
          observedAt: Date.now(),
        });
        await worker.periodic('1', async () => {
          pins.push(state.dirty.held.pins);
          return true;
        });
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          full: false,
        });
        // The page pinned both messages; completing the source released the unconsumed one
        // before the final sweep, not only when the scan ended.
        expect(Math.max(...pins)).toBeGreaterThan(0);
        expect(pins.at(-1)).toBe(0);
        while ((await inboxOf(connection).countDocuments()) > 0) await worker.drainInbox('1');
        expect(state.dirty.held).toEqual({ reads: 0, pins: 0, settled: 0 });
        expect(state.dirty.size).toBe(0);
        expect(state.captureVersions.size).toBe(0);
      } finally {
        await worker.stop();
      }
    }));

  it('dead-letters an oversized inbox event without failing history sources', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      const limits = ARCHIVE_LIMITS as { pipelineBytes: number };
      const original = limits.pipelineBytes;
      const inbox = connection.collection('archive_inbox');
      try {
        await worker.initialize('1');
        await inbox.insertOne({
          eventId: 'huge',
          kind: 'delete',
          bulk: false,
          channelId: '10',
          messageId: '106',
          payload: { padding: 'x'.repeat(8192) },
          observedAt: Date.now() - 2000,
          state: 'pending',
          attempts: 0,
        });
        await worker.capture({
          eventId: 'small',
          guildId: '1',
          channelId: '10',
          messageId: '107',
          kind: 'delete',
          bulk: false,
          observedAt: Date.now() - 1000,
        });
        limits.pipelineBytes = 4096;
        await worker.periodic('1');
        expect(await inbox.findOne({ eventId: 'huge' })).toMatchObject({
          state: 'dead',
          lastError: 'Archive inbox event exceeds memory budget',
        });
        expect(await inbox.findOne({ eventId: 'small' })).toBeNull();
        expect(
          (await connection.collection<StoredMessage>('messages').findOne({ _id: '107' }))
            ?.deletedAt,
        ).toBeDefined();
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          result: { issues: [] },
        });
      } finally {
        limits.pipelineBytes = original;
        await worker.stop();
      }
    }));
});
