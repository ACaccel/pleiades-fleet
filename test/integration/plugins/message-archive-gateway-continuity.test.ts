/** msg-archive worker integration: Gateway continuity records: confirmation, gaps, sessions and full-run requirements. */
import type * as StorageModule from '../../../src/infra/archive/storage-usage';
import { describe, expect, it, vi } from 'vitest';
import { type ConnectionManager } from '../../../src/infra/mongo/connection-manager';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { asGuildId } from '../../../src/core/ids';
import { ArchiveGatewayDecoder } from '../../../src/plugins/message-backup/runtime/gateway-event';
import type { ArchiveGatewayReadiness } from '../../../src/plugins/message-backup/runtime/gateway-readiness';
import { ArchiveContinuityConflictError } from '../../../src/core/archive/errors';
import type { ArchiveWorker } from '../../../src/plugins/message-backup/runtime/worker';
import { ArchivePolicySchema } from '../../../src/core/archive/policy';
import type { ArchiveGatewayContinuity } from '../../../src/core/archive/types';
import { ARCHIVE_RESCAN_SAFETY_MS } from '../../../src/core/archive/continuity';
import { withFreshConnection } from '../helpers/mongo';
import { buildArchiveWorker } from '../../helpers/archive-worker-fixture';
import { collectChannels } from '../../../src/plugins/message-backup/internal/collect-channels';
import {
  rawMessage,
  restRead,
  fixture,
  runs,
  type Db,
  snowflakeAt,
  setWatermark,
  continuityOf,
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

describe('msg-archive Gateway continuity', () => {
  /** A controllable Gateway: connected through `through` (default now) or not at all. */
  const fakeGateway = () => {
    const control: { connected: boolean; through?: number } = { connected: true };
    const gateway: ArchiveGatewayReadiness = {
      confirmedThrough: (now) =>
        control.connected ? Math.min(now, control.through ?? now) : undefined,
      sessions: () => new Map(),
    };
    return { control, gateway };
  };
  /** Runs one continuity heartbeat through the worker's (faked) interval timer. */
  const heartbeat = async (
    connection: Db,
    expected: (record: ArchiveGatewayContinuity) => void,
  ) => {
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(async () => expected((await continuityOf(connection))!));
  };
  const later = async (after: number) => {
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(after));
    return Date.now();
  };
  const sessionPacket = (session: string, guilds: string[]) => ({
    t: 'READY',
    s: 1,
    d: { session_id: session, guilds: guilds.map((id) => ({ id })) },
  });
  const replaceSession = async (
    worker: ArchiveWorker,
    decoder: ArchiveGatewayDecoder,
    session: string,
    observedAt: number,
  ) => {
    for (const event of decoder.decode(sessionPacket(session, ['1', '9']), 0, observedAt))
      await worker.capture(event);
  };

  it.each([
    { shard: 'connected', connected: true },
    { shard: 'disconnected', connected: false },
  ])(
    'confirms continuity at shutdown only while connected and never past cancellation ($shard)',
    async ({ connected }) =>
      withFreshConnection(async (connection) => {
        const { control, gateway } = fakeGateway();
        control.connected = connected;
        const { worker } = fixture(
          new StaticConnectionManager(connection),
          rawMessage,
          undefined,
          {},
          { gateway },
        );
        await worker.initialize('1');
        const opened = (await continuityOf(connection))!;
        expect(opened).toMatchObject({ fullRequired: true, gapVersion: 0, breaks: [] });
        expect(opened.continuousSince).toBe(opened.confirmedAt);
        await later(opened.confirmedAt);
        worker.cancel();
        const cancelledBy = Date.now();
        await later(cancelledBy);
        await worker.stop();
        const stopped = (await continuityOf(connection))!;
        if (connected) {
          expect(stopped.confirmedAt).toBeGreaterThan(opened.confirmedAt);
          expect(stopped.confirmedAt).toBeLessThanOrEqual(cancelledBy);
        } else expect(stopped.confirmedAt).toBe(opened.confirmedAt);
      }),
  );

  it('holds confirmation back to events still being written and never moves it backwards', async () =>
    withFreshConnection(async (connection) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const { control, gateway } = fakeGateway();
      const { worker } = fixture(
        new StaticConnectionManager(connection),
        rawMessage,
        undefined,
        {},
        { gateway },
      );
      try {
        const state = await worker.initialize('1');
        const opened = state.continuity.confirmedAt;
        let release!: () => void;
        const blocked = new Promise<void>((resolve) => {
          release = resolve;
        });
        const enqueue = state.repos.inbox.enqueue.bind(state.repos.inbox);
        vi.spyOn(state.repos.inbox, 'enqueue').mockImplementationOnce(async (entry) => {
          await blocked;
          return enqueue(entry);
        });
        const observedAt = await later(opened);
        const pending = worker.capture({
          eventId: 'delete:held',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'delete',
          bulk: false,
          observedAt,
        });
        await later(observedAt);
        await heartbeat(connection, (record) => expect(record.confirmedAt).toBe(observedAt));
        release();
        await pending;
        await heartbeat(connection, (record) =>
          expect(record.confirmedAt).toBeGreaterThan(observedAt),
        );
        const confirmed = state.continuity.confirmedAt;
        control.through = opened;
        await heartbeat(connection, (record) => expect(record.confirmedAt).toBe(confirmed));
      } finally {
        vi.useRealTimers();
        await worker.stop();
      }
    }));

  it.each(['capture overflow', 'failed inbox write', 'recorded gap event'] as const)(
    'keeps a full reconciliation required across a restart after a %s',
    async (cause) =>
      withFreshConnection(async (connection) => {
        const manager = new StaticConnectionManager(connection);
        const first = fixture(manager, rawMessage, undefined, { max_pending_events: 1 });
        await first.worker.periodic('1');
        const state = await first.worker.initialize('1');
        expect(state.continuity.fullRequired).toBe(false);
        const gapVersion = state.continuity.gapVersion;
        const event = {
          eventId: 'delete:1',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'delete' as const,
          bulk: false,
          observedAt: Date.now(),
        };
        if (cause === 'capture overflow') {
          const admitted = first.worker.capture(event);
          await expect(first.worker.capture({ ...event, eventId: 'delete:2' })).rejects.toThrow(
            'queue overflow',
          );
          await admitted;
        } else if (cause === 'failed inbox write') {
          vi.spyOn(state.repos.inbox, 'enqueue').mockRejectedValueOnce(
            new Error('inbox write failed'),
          );
          await expect(first.worker.capture(event)).rejects.toThrow('inbox write failed');
        } else await first.worker.markGap('test gap');
        expect(state.continuity.fullRequired).toBe(true);
        expect(state.continuity.gapVersion).toBeGreaterThan(gapVersion);
        // Durable before the capture or gap call returned.
        expect(await continuityOf(connection)).toMatchObject({
          fullRequired: true,
          gapVersion: state.continuity.gapVersion,
        });
        await first.worker.stop();
        const second = fixture(manager);
        try {
          await second.worker.periodic('1');
          expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
            status: 'complete',
            full: true,
          });
          expect(await runs(connection).findOne({ _id: 'current' })).not.toHaveProperty(
            'rescanFrom',
          );
          expect(await continuityOf(connection)).toMatchObject({ fullRequired: false, breaks: [] });
        } finally {
          await second.worker.stop();
        }
      }),
  );

  it('flags a gap for events dropped before the guild was opened', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const first = fixture(manager);
      await first.worker.periodic('1');
      await first.worker.stop();
      const second = fixture(manager, rawMessage, undefined, { max_pending_events: 1 });
      const event = {
        eventId: 'delete:1',
        guildId: '1',
        channelId: '10',
        messageId: '101',
        kind: 'delete' as const,
        bulk: false,
        observedAt: Date.now(),
      };
      try {
        const admitted = second.worker.capture(event);
        await expect(second.worker.capture({ ...event, eventId: 'delete:2' })).rejects.toThrow(
          'queue overflow',
        );
        await admitted;
        const state = await second.worker.initialize('1');
        expect(state.continuity.fullRequired).toBe(true);
        expect(await continuityOf(connection)).toMatchObject({ fullRequired: true, gapVersion: 1 });
      } finally {
        await second.worker.stop();
      }
    }));

  it('moves past a run gap version whose continuity write was lost before a restart', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const first = fixture(manager);
      await first.worker.periodic('1');
      await first.worker.stop();
      // The run counted three gaps the record never saw.
      await runs(connection).updateOne({ _id: 'current' }, { $set: { 'origin.gapVersion': 3 } });
      const second = fixture(manager);
      try {
        const state = await second.worker.initialize('1');
        expect(state.continuity).toMatchObject({ gapVersion: 4, fullRequired: true });
        await advanceClock((await runs(connection).findOne({ _id: 'current' }))!.cutoff);
        await second.worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          full: true,
          origin: { gapVersion: 4 },
        });
        expect(state.continuity.fullRequired).toBe(false);
      } finally {
        await second.worker.stop();
      }
    }));

  it('keeps a full requirement raised while a full run was in progress', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const history = failingHistory(client);
      try {
        await worker.periodic('1');
        const blocked = await runs(connection).findOne({ _id: 'current' });
        expect(blocked).toMatchObject({ status: 'partial', full: true });
        await worker.markGap('gap after the run began');
        history.failing = false;
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          runId: blocked!.runId,
          status: 'complete',
        });
        await advanceClock(blocked!.cutoff);
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({ full: true });
      } finally {
        await worker.stop();
      }
    }));

  it('records a Gateway gap for every other guild when one guild fails', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const unavailable = new Error('guild 2 database unavailable');
      const { worker } = buildArchiveWorker({
        connections: {
          getConnection: async (guildId: string) => {
            if (guildId === '2') throw unavailable;
            return manager.getConnection(asGuildId(guildId));
          },
        } as unknown as ConnectionManager,
        get: restRead(rawMessage),
        worker: {
          registry: {
            getRepos: () => undefined,
            getChannel: () => undefined,
            getRole: () => undefined,
            listGuildIds: () => ['1', '2'],
          },
          policy: ArchivePolicySchema.parse({ guildIds: ['1', '2'] }),
          guildIds: ['2', '1'],
        },
      });
      try {
        const failure = await worker.markGap('gateway-disconnect').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(AggregateError);
        expect((failure as AggregateError).errors).toEqual([unavailable]);
        expect((await worker.initialize('1')).continuity.fullRequired).toBe(true);
        expect(await connection.collection('archive_inbox').findOne({ kind: 'gap' })).toMatchObject(
          { payload: { reason: 'gateway-disconnect' } },
        );
      } finally {
        await worker.stop();
      }
    }));

  it('keeps the gap flag when the gap event itself cannot be written', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      try {
        await worker.periodic('1');
        const state = await worker.initialize('1');
        const gapVersion = state.continuity.gapVersion;
        vi.spyOn(state.repos.inbox, 'enqueue').mockRejectedValueOnce(
          new Error('inbox write failed'),
        );
        const failure = await worker.markGap('gateway-disconnect').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(AggregateError);
        expect(state.continuity).toMatchObject({ fullRequired: true, gapVersion: gapVersion + 1 });
        expect(await continuityOf(connection)).toMatchObject({
          fullRequired: true,
          gapVersion: gapVersion + 1,
        });
      } finally {
        await worker.stop();
      }
    }));

  it('keeps an applied gap event retryable until its flag is durable', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      try {
        const state = await worker.initialize('1');
        await state.repos.inbox.enqueue({
          eventId: 'gap:queued',
          kind: 'gap',
          channelId: '',
          payload: { reason: 'test' },
          observedAt: Date.now(),
        });
        vi.spyOn(state.continuity.repo, 'write').mockRejectedValueOnce(
          new Error('continuity write failed'),
        );
        await worker.drainInbox('1');
        expect(
          await connection.collection('archive_inbox').findOne({ eventId: 'gap:queued' }),
        ).toMatchObject({ state: 'pending', lastError: expect.stringContaining('continuity') });
      } finally {
        await worker.stop();
      }
    }));

  it('forces a full run for a dead letter without a source', async () =>
    withFreshConnection(async (connection) => {
      const { worker, logger } = fixture(new StaticConnectionManager(connection));
      const warn = vi.spyOn(logger, 'warn');
      try {
        await worker.periodic('1');
        await connection.collection('archive_inbox').insertOne({
          eventId: 'gap:dead',
          kind: 'gap',
          channelId: '',
          payload: {},
          observedAt: Date.now(),
          state: 'dead',
          attempts: 11,
        });
        await advanceClock((await runs(connection).findOne({ _id: 'current' }))!.cutoff);
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          full: true,
        });
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({ eventIds: ['gap:dead'] }),
          'Archive dead letter without a source; full reconciliation required',
        );
      } finally {
        await worker.stop();
      }
    }));

  it('stops writing continuity once another boot claimed the record', async () =>
    withFreshConnection(async (connection) => {
      const { worker, logger } = fixture(new StaticConnectionManager(connection));
      const warn = vi.spyOn(logger, 'warn');
      await worker.initialize('1');
      await connection
        .collection('archive_gateway_continuity')
        .updateOne({ _id: 'current' as never }, { $set: { bootId: 'successor' } });
      await worker.stop();
      expect(await continuityOf(connection)).toMatchObject({ bootId: 'successor' });
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(ArchiveContinuityConflictError) }),
        'Archive Gateway continuity not persisted',
      );
    }));

  it('starts with a full reconciliation when the continuity record is malformed', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const first = fixture(manager);
      await first.worker.periodic('1');
      await first.worker.stop();
      await connection
        .collection('archive_gateway_continuity')
        .updateOne({ _id: 'current' as never }, { $set: { breaks: 'not a list' } });
      const second = fixture(manager);
      try {
        expect((await second.worker.initialize('1')).continuity.fullRequired).toBe(true);
      } finally {
        await second.worker.stop();
      }
    }));

  it('scans a source fully after the bot lost sight of it, and only then', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const decoder = new ArchiveGatewayDecoder('process');
      let visible = true;
      Object.assign(client, { user: { id: 'bot' } });
      client.channels.cache.set('10', {
        isDMBased: () => false,
        permissionsFor: () => ({ has: () => visible }),
      } as never);
      const update = async () => {
        for (const event of decoder.decode(
          { t: 'CHANNEL_UPDATE', s: 2, d: { id: '10', guild_id: '1' } },
          0,
          Date.now(),
        ))
          await worker.capture(event);
      };
      try {
        await worker.periodic('1');
        const state = await worker.initialize('1');
        const gapVersion = state.continuity.gapVersion;
        await update();
        expect(state.continuity.breaks).toEqual([]);
        visible = false;
        await update();
        expect(state.continuity.breaks).toMatchObject([{ channelId: '10' }]);
        expect(state.continuity.gapVersion).toBe(gapVersion);
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
        visible = true;
        await setWatermark(connection, '10', Date.now() - 1000);
        await advanceClock((await runs(connection).findOne({ _id: 'current' }))!.cutoff);
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          full: false,
          fullChannelIds: ['10'],
        });
        expect((await checkpointOf(connection, '10'))?.['lower']).toBeUndefined();
        expect(state.continuity.breaks).toEqual([]);
      } finally {
        await worker.stop();
      }
    }));

  it('scans a source fully in the next run once it becomes readable again', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      try {
        await worker.periodic('1');
        await connection
          .collection('archive_channels')
          .updateOne({ channelId: '10' }, { $set: { access: 'denied' } });
        await advanceClock((await runs(connection).findOne({ _id: 'current' }))!.cutoff);
        await worker.periodic('1');
        const regained = await runs(connection).findOne({ _id: 'current' });
        expect(regained).toMatchObject({ status: 'complete', full: false });
        expect(regained).not.toHaveProperty('fullChannelIds');
        expect((await worker.initialize('1')).continuity.breaks).toMatchObject([
          { channelId: '10' },
        ]);
        await advanceClock(regained!.cutoff);
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          fullChannelIds: ['10'],
        });
        expect((await checkpointOf(connection, '10'))?.['lower']).toBeUndefined();
      } finally {
        await worker.stop();
      }
    }));

  it('bounds replaced sessions like restarts and settles only breaks before each run', async () =>
    withFreshConnection(async (connection) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const { gateway } = fakeGateway();
      const { worker, client } = fixture(
        new StaticConnectionManager(connection),
        rawMessage,
        undefined,
        {},
        { gateway },
      );
      const decoder = new ArchiveGatewayDecoder('process');
      decoder.seed(0, 'one');
      try {
        // A full run planned before the replacement cannot settle its break.
        const history = failingHistory(client);
        await worker.periodic('1');
        const before = await runs(connection).findOne({ _id: 'current' });
        expect(before).toMatchObject({ status: 'partial', full: true });
        const state = await worker.initialize('1');
        await later(state.continuity.confirmedAt);
        await heartbeat(connection, (record) =>
          expect(record.confirmedAt).toBeGreaterThan(record.continuousSince),
        );
        const { gapVersion, confirmedAt } = state.continuity;
        for (const event of decoder.decode({ t: 'RESUMED', s: 9, d: {} }, 0, Date.now()))
          await worker.capture(event);
        expect(state.continuity.breaks).toEqual([]);
        const replacedAt = await later(confirmedAt);
        await replaceSession(worker, decoder, 'two', replacedAt);
        // Bounded, not a gap: the pending full requirement is neither raised nor cleared.
        expect(state.continuity).toMatchObject({
          gapVersion,
          fullRequired: true,
          continuousSince: replacedAt,
        });
        expect(state.continuity.breaks).toEqual([
          { index: 1, start: confirmedAt, channelId: null },
        ]);
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
        await vi.waitFor(async () =>
          expect(await continuityOf(connection)).toMatchObject({ breaks: state.continuity.breaks }),
        );
        history.failing = false;
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          runId: before!.runId,
          status: 'complete',
        });
        expect(state.continuity.fullRequired).toBe(false);
        expect(state.continuity.breaks).toHaveLength(1);
        // Another replacement while the next run is in progress stays pending after it.
        await setWatermark(connection, '10', Date.now() + 86_400_000);
        const discover = vi.mocked(collectChannels).getMockImplementation()!;
        let secondBreak = 0;
        vi.mocked(collectChannels).mockImplementationOnce(async (...args) => {
          secondBreak = await later(replacedAt);
          state.continuity.confirmedAt = secondBreak;
          await replaceSession(worker, decoder, 'three', secondBreak);
          return discover(...args);
        });
        await advanceClock(replacedAt);
        await worker.periodic('1');
        const rescanFrom = confirmedAt - ARCHIVE_RESCAN_SAFETY_MS;
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          full: false,
          rescanFrom,
          origin: { breakIndex: 1 },
        });
        expect((await checkpointOf(connection, '10'))?.['lower']).toBe(
          snowflakeAt(rescanFrom - 60 * 60_000),
        );
        expect(state.continuity.breaks).toEqual([
          { index: 2, start: secondBreak, channelId: null },
        ]);
        await advanceClock(secondBreak);
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          rescanFrom: secondBreak - ARCHIVE_RESCAN_SAFETY_MS,
          origin: { breakIndex: 2 },
        });
        expect(state.continuity.breaks).toEqual([]);
        expect(await continuityOf(connection)).toMatchObject({ breaks: [] });
      } finally {
        vi.useRealTimers();
        await worker.stop();
      }
    }));

  it('keeps the earlier restart downtime when a session is replaced before it settles', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const first = fixture(manager);
      await first.worker.periodic('1');
      await first.worker.stop();
      const downtimeFrom = (await continuityOf(connection))!.confirmedAt;
      const second = fixture(manager);
      const decoder = new ArchiveGatewayDecoder('process');
      decoder.seed(0, 'one');
      try {
        const state = await second.worker.initialize('1');
        await replaceSession(
          second.worker,
          decoder,
          'two',
          await later(state.continuity.confirmedAt),
        );
        expect(state.continuity.breaks.map((entry) => entry.start)).toEqual([
          downtimeFrom,
          state.continuity.confirmedAt,
        ]);
        await second.worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          full: false,
          rescanFrom: downtimeFrom - ARCHIVE_RESCAN_SAFETY_MS,
        });
      } finally {
        await second.worker.stop();
      }
    }));

  it('treats channel and thread events as discovery without an inbox event or full pass', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      const decoder = new ArchiveGatewayDecoder('process');
      try {
        await worker.periodic('1');
        const state = await worker.initialize('1');
        const gapVersion = state.continuity.gapVersion;
        for (const [sequence, t] of ['CHANNEL_CREATE', 'CHANNEL_UPDATE', 'THREAD_DELETE'].entries())
          for (const event of decoder.decode(
            { t, s: sequence + 2, d: { id: '30', guild_id: '1', parent_id: '10' } },
            0,
            Date.now(),
          ))
            await worker.capture(event);
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
        expect(state.continuity.gapVersion).toBe(gapVersion);
        expect(state.continuity.breaks).toEqual([]);
        await advanceClock((await runs(connection).findOne({ _id: 'current' }))!.cutoff);
        await worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          full: false,
        });
      } finally {
        await worker.stop();
      }
    }));
});
