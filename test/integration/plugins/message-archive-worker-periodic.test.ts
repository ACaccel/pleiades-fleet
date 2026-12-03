/** msg-archive worker integration: Periodic scans, their progress panels and resumption across restarts. */
import type { ArchivePanelDelivery } from '../../../src/plugins/message-backup/runtime/backup-notifier';
import { MongoArchiveScheduleRepo } from '../../../src/persistence/repositories/archive-schedule.repo';
import type * as StorageModule from '../../../src/infra/archive/storage-usage';
import { describe, expect, it, vi } from 'vitest';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { buildArchiveRepos } from '../../../src/persistence/repositories/archive-repos';
import { ARCHIVE_RESCAN_SAFETY_MS } from '../../../src/core/archive/continuity';
import { withFreshConnection } from '../helpers/mongo';
import { type StoredMessage } from '../../helpers/archive-worker-fixture';
import { cardHeadings, cardSummary, lastCardEdit } from '../../helpers/archive-panel';
import {
  rawMessage,
  fixture,
  runs,
  inventory,
  snowflakeAt,
  setWatermark,
  continuityOf,
  checkpointOf,
  queueFullBackup,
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

describe('msg-archive worker periodic scans and panels', () => {
  it('pauses periodic backup for a full backup and resumes the same durable cutoff with separate checkpoints', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      let periodic: Promise<void> | undefined;
      let periodicEnded = false;
      try {
        const state = await worker.initialize('1');
        let enter!: () => void;
        const entered = new Promise<void>((resolve) => {
          enter = resolve;
        });
        vi.mocked(client.rest.get).mockImplementationOnce(async (_route, options) => {
          enter();
          return new Promise((_resolve, reject) => {
            const abort = () => reject(new Error('scan read cancelled'));
            if (options?.signal?.aborted) abort();
            else options?.signal?.addEventListener('abort', abort, { once: true });
          });
        });
        periodic = worker.periodic('1').then(() => {
          periodicEnded = true;
        });
        await entered;
        const interrupted = await connection.collection('archive_periodic_runs').findOne({});
        const originalClaim = state.repos.jobs.claimJob.bind(state.repos.jobs);
        vi.spyOn(state.repos.jobs, 'claimJob').mockImplementation(async (...args) => {
          expect(periodicEnded).toBe(true);
          expect(state.work.periodicActive).toBe(false);
          return originalClaim(...args);
        });
        await queueFullBackup(connection);
        await worker.pollJobs('1');
        await periodic;
        expect(
          await connection.collection('archive_jobs').findOne({ jobId: '1:backup' }),
        ).toMatchObject({ status: 'complete' });
        expect(await checkpointOf(connection, '10', 'full-backup')).toMatchObject({
          runId: 'full:backup',
          complete: true,
        });
        expect(await connection.collection('archive_periodic_runs').findOne({})).toMatchObject({
          runId: interrupted?.['runId'],
          cutoff: interrupted?.['cutoff'],
          status: 'partial',
        });
        await worker.periodic('1');
        const resumed = await connection.collection('archive_periodic_runs').findOne({});
        expect(resumed).toMatchObject({
          runId: interrupted?.['runId'],
          cutoff: interrupted?.['cutoff'],
          status: 'complete',
          progress: { messages: { scanned: 1, admitted: 1, durable: 1 } },
        });
        // Each kind kept its own checkpoint: the full backup never reset the periodic one.
        expect(await checkpointOf(connection, '10')).toMatchObject({
          runId: interrupted?.['runId'],
          complete: true,
        });
        expect(await checkpointOf(connection, '10', 'full-backup')).toMatchObject({
          runId: 'full:backup',
        });
      } finally {
        worker.cancel();
        await periodic;
        await worker.stop();
      }
    }));

  it('keeps live capture and full backups active while periodic scans default disabled', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      try {
        await worker.scheduledPeriodic('1', 60_000);
        expect(client.rest.get).not.toHaveBeenCalled();
        await worker.capture({
          eventId: 'disabled-delete',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'delete',
          bulk: false,
          observedAt: Date.now(),
        });
        await worker.pollJobs('1');
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
        expect(
          await connection.collection<StoredMessage>('messages').findOne({ _id: '101' }),
        ).toHaveProperty('deletedAt');
        await queueFullBackup(connection, 'disabled');
        await worker.pollJobs('1');
        expect(
          await connection.collection('archive_jobs').findOne({ jobId: '1:disabled' }),
        ).toMatchObject({ status: 'complete' });
        await new MongoArchiveScheduleRepo(connection, 60_000).update({ enabled: true });
        await worker.scheduledPeriodic('1', 60_000);
        expect(client.rest.get).toHaveBeenCalled();
      } finally {
        await worker.stop();
      }
    }));

  it('keeps a due scan due when control work wins admission during its schedule claim', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const state = await worker.initialize('1');
      const store = new MongoArchiveScheduleRepo(connection, 60_000);
      const scheduled = await store.update({ enabled: true });
      const start = MongoArchiveScheduleRepo.prototype.start;
      // Control work takes the slot while the schedule claim is in flight.
      let releaseJob!: () => void;
      const jobHeld = new Promise<void>((resolve) => {
        releaseJob = resolve;
      });
      let job: Promise<void> | undefined;
      const claim = vi
        .spyOn(MongoArchiveScheduleRepo.prototype, 'start')
        .mockImplementation(async function (this: MongoArchiveScheduleRepo) {
          const result = await start.call(this);
          job = state.work.runJob(
            async () => false,
            async () => undefined,
            () => jobHeld,
          );
          return result;
        });
      try {
        await worker.scheduledPeriodic('1', 60_000);
        expect(client.rest.get).not.toHaveBeenCalled();
        expect(await store.read()).toMatchObject({
          nextRunAt: scheduled.nextRunAt,
          running: false,
        });
        claim.mockRestore();
        releaseJob();
        await job;
        await worker.scheduledPeriodic('1', 60_000);
        expect(await connection.collection('archive_periodic_runs').findOne({})).toMatchObject({
          status: 'complete',
        });
      } finally {
        claim.mockRestore();
        releaseJob();
        await job;
        await worker.stop();
      }
    }));

  it('notifies once after three failed passes and once on recovery, without repeating after a restart', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const notifications = {
        send: vi.fn(async () => ({ id: '90', channelId: '10' })),
        patch: vi.fn(),
        delete: vi.fn(),
      };
      const first = fixture(manager, rawMessage, notifications, {}, { adminIds: ['42'] });
      const failing = failingHistory(first.client);
      const store = new MongoArchiveScheduleRepo(connection, 60_000);
      await store.update({ enabled: true });
      const due = () =>
        connection
          .collection<{ _id: string }>('archive_schedule')
          .updateOne({ _id: 'current' }, { $set: { nextRunAt: 0 } });
      type Sent = { content?: string; allowedMentions: unknown };
      const sent = () =>
        notifications.send.mock.calls.map((call) => (call as unknown as [Sent])[0]);
      // Pass summaries share the debug channel; only notice cards matter here.
      const titles = () =>
        cardHeadings(sent()).filter((title) => title.startsWith('replies:archive.notice_'));
      const lines = () => sent().filter((message) => message.content !== undefined);
      try {
        for (let pass = 0; pass < 4; pass += 1) {
          await first.worker.scheduledPeriodic('1', 60_000);
          await due();
          if (pass === 1) expect(titles()).toEqual([]);
        }
        expect(titles()).toEqual(['replies:archive.notice_failing_title']);
        // The mention line precedes the card and is the only message that pings.
        expect(lines()).toEqual([
          {
            content: '<@42> replies:archive.notice_failing_title',
            allowedMentions: { parse: [], users: ['42'] },
          },
        ]);
      } finally {
        await first.worker.stop();
      }
      const second = fixture(manager, rawMessage, notifications);
      failingHistory(second.client, false);
      expect(failing.failing).toBe(true);
      try {
        await second.worker.scheduledPeriodic('1', 60_000);
        expect(titles()).toEqual([
          'replies:archive.notice_failing_title',
          'replies:archive.notice_recovered_title',
        ]);
        await due();
        await second.worker.scheduledPeriodic('1', 60_000);
        expect(titles()).toHaveLength(2);
      } finally {
        await second.worker.stop();
      }
    }));

  it('posts periodic progress before scanning, edits it through completion and replaces it next pass', async () =>
    withFreshConnection(async (connection) => {
      let id = 70;
      const notifications = {
        send: vi.fn(async () => ({ id: String((id += 1)), channelId: '10' })),
        patch: vi.fn(),
        delete: vi.fn(async () => undefined),
      };
      const { worker, client } = fixture(
        new StaticConnectionManager(connection),
        rawMessage,
        notifications,
        { overlap_minutes: 30 },
      );
      const store = new MongoArchiveScheduleRepo(connection, 60_000);
      await store.update({ enabled: true });
      const summaries = () =>
        notifications.send.mock.calls.map((call) => cardSummary((call as unknown[])[0]));
      const edits = () =>
        notifications.patch.mock.calls.map((call) =>
          cardSummary(((call as unknown[])[1] as { body: unknown }).body),
        );
      let release!: () => void;
      let enter!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let passing: Promise<void> | undefined;
      try {
        await worker.initialize('1');
        vi.mocked(client.rest.get).mockImplementationOnce(async () => {
          enter();
          await held;
          return [rawMessage()];
        });
        passing = worker.scheduledPeriodic('1', 60_000);
        await entered;
        // Progress publishes on its own async chain; wait for its edit and stored panel.
        await vi.waitFor(async () => {
          expect(edits().length).toBeGreaterThan(0);
          expect((await store.read()).summary).toMatchObject({ channelId: '10', messageId: '71' });
        });
        expect(summaries()).toEqual([
          expect.objectContaining({ title: 'replies:archive.summary_title_running' }),
        ]);
        expect(
          edits().every((embed) => embed?.title === 'replies:archive.summary_title_running'),
        ).toBe(true);
        expect(notifications.delete).not.toHaveBeenCalled();
        release();
        await passing;
        const first = await runs(connection).findOne({});
        expect(first).toMatchObject({ status: 'complete', full: true });
        expect(first?.coverageFrom).toBeUndefined();
        expect(notifications.send).toHaveBeenCalledTimes(1);
        expect(edits().at(-1)).toMatchObject({
          title: 'replies:archive.summary_title_complete',
          description: expect.stringContaining('replies:archive.summary_range_full'),
        });
        expect(
          notifications.patch.mock.calls.every((call) => call[0] === '/channels/10/messages/71'),
        ).toBe(true);
        expect(notifications.delete).not.toHaveBeenCalled();

        await connection
          .collection<{ _id: string }>('archive_schedule')
          .updateOne({ _id: 'current' }, { $set: { nextRunAt: 0 } });
        await worker.scheduledPeriodic('1', 60_000);
        const second = await runs(connection).findOne({});
        expect(second).toMatchObject({ status: 'complete', full: false });
        expect(second?.coverageFrom).toBe(
          Math.min(first!.cutoff, second?.rescanFrom ?? first!.cutoff) - 30 * 60_000,
        );
        expect(summaries()[1]).toMatchObject({
          title: 'replies:archive.summary_title_running',
          description: expect.stringContaining('replies:archive.summary_range'),
        });
        expect(edits().at(-1)).toMatchObject({
          title: 'replies:archive.summary_title_complete',
          description: expect.stringContaining('replies:archive.summary_range'),
        });
        expect(notifications.send).toHaveBeenCalledTimes(2);
        expect(notifications.patch.mock.calls.at(-1)?.[0]).toBe('/channels/10/messages/72');
        expect(notifications.delete).toHaveBeenCalledExactlyOnceWith('/channels/10/messages/71');
        expect((await store.read()).summary).toEqual({
          channelId: '10',
          messageId: '72',
          startedAt: second?.passStartedAt,
        });
      } finally {
        release();
        await passing;
        await worker.stop();
      }
    }));

  it('finishes a paused pass panel and replaces it when the same run resumes after a restart', async () =>
    withFreshConnection(async (connection) => {
      let id = 80;
      const notifications = {
        send: vi.fn(async () => ({ id: String((id += 1)), channelId: '10' })),
        patch: vi.fn(),
        delete: vi.fn(async () => undefined),
      };
      const manager = new StaticConnectionManager(connection);
      const first = fixture(manager, rawMessage, notifications);
      let activeWorker = first.worker;
      const store = new MongoArchiveScheduleRepo(connection, 60_000);
      await store.update({ enabled: true });
      try {
        const state = await first.worker.initialize('1');
        const listChannels = state.repos.channels.listChannels.bind(state.repos.channels);
        vi.spyOn(state.repos.channels, 'listChannels').mockImplementationOnce(async () => {
          await store.update({ enabled: false });
          return listChannels();
        });
        await first.worker.scheduledPeriodic('1', 60_000);
        const paused = await runs(connection).findOne({});
        expect(paused).toMatchObject({ status: 'partial' });
        expect(notifications.send).toHaveBeenCalledTimes(1);
        expect(lastCardEdit(notifications.patch)).toEqual({
          route: '/channels/10/messages/81',
          title: 'replies:archive.summary_title_cancelled',
        });
        expect((await store.read()).summary).toEqual({
          channelId: '10',
          messageId: '81',
          startedAt: paused?.passStartedAt,
        });
        expect(notifications.delete).not.toHaveBeenCalled();
        await first.worker.stop();
        await advanceClock(paused!.passStartedAt!);
        const second = fixture(manager, rawMessage, notifications);
        activeWorker = second.worker;
        await store.update({ enabled: true });
        await second.worker.scheduledPeriodic('1', 60_000);
        const resumed = await runs(connection).findOne({});
        expect(resumed).toMatchObject({
          runId: paused?.runId,
          cutoff: paused?.cutoff,
          status: 'complete',
        });
        expect(resumed?.passStartedAt).toBeGreaterThan(paused!.passStartedAt!);
        expect(notifications.send).toHaveBeenCalledTimes(2);
        expect(notifications.delete).toHaveBeenCalledExactlyOnceWith('/channels/10/messages/81');
        expect(lastCardEdit(notifications.patch)).toEqual({
          route: '/channels/10/messages/82',
          title: 'replies:archive.summary_title_complete',
        });
        expect((await store.read()).summary).toEqual({
          channelId: '10',
          messageId: '82',
          startedAt: resumed?.passStartedAt,
        });
      } finally {
        await activeWorker.stop();
      }
    }));

  it('recovers a failed initial periodic panel send on the next progress update without duplicates', async () =>
    withFreshConnection(async (connection) => {
      const notifications = {
        send: vi.fn().mockRejectedValueOnce(new Error('temporary send failure')).mockResolvedValue({
          id: '81',
          channelId: '10',
        }),
        patch: vi.fn(),
        delete: vi.fn(async () => undefined),
      };
      const { worker, client } = fixture(
        new StaticConnectionManager(connection),
        rawMessage,
        notifications,
      );
      const store = new MongoArchiveScheduleRepo(connection, 60_000);
      await store.update({ enabled: true });
      let release!: () => void;
      let enter!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let passing: Promise<void> | undefined;
      try {
        await worker.initialize('1');
        vi.mocked(client.rest.get).mockImplementationOnce(async () => {
          enter();
          await held;
          return [rawMessage()];
        });
        passing = worker.scheduledPeriodic('1', 60_000);
        await entered;
        // The retried send and its stored panel land on the progress chain, not this one.
        await vi.waitFor(async () => {
          expect(notifications.send).toHaveBeenCalledTimes(2);
          expect((await store.read()).summary).toMatchObject({ channelId: '10', messageId: '81' });
        });
        expect(await runs(connection).findOne({})).toMatchObject({ status: 'running' });
        release();
        await passing;
        expect(await runs(connection).findOne({})).toMatchObject({ status: 'complete' });
        expect(notifications.send).toHaveBeenCalledTimes(2);
        expect(notifications.delete).not.toHaveBeenCalled();
        expect(lastCardEdit(notifications.patch)).toEqual({
          route: '/channels/10/messages/81',
          title: 'replies:archive.summary_title_complete',
        });
      } finally {
        release();
        await passing;
        await worker.stop();
      }
    }));

  it('counts capture-only skips as failures and lets a pass complete with gaps reset the streak', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      const store = new MongoArchiveScheduleRepo(connection, 60_000);
      const due = () =>
        connection
          .collection<{ _id: string }>('archive_schedule')
          .updateOne({ _id: 'current' }, { $set: { nextRunAt: 0 } });
      try {
        const state = await worker.initialize('1');
        await store.update({ enabled: true });
        state.ready = false;
        await worker.scheduledPeriodic('1', 60_000);
        await due();
        await worker.scheduledPeriodic('1', 60_000);
        await due();
        expect(await store.read()).toMatchObject({ failureStreak: 2, running: false });
        expect(await connection.collection('archive_periodic_runs').countDocuments()).toBe(0);
        state.ready = true;
        inventory(
          [{ id: '10', name: 'room' }],
          [{ pass: 'history', channelId: '11', reason: 'missing-view-channel' }],
          [{ id: '11', name: 'hidden' }],
        );
        await worker.scheduledPeriodic('1', 60_000);
        expect(await runs(connection).findOne({ _id: 'current' })).toMatchObject({
          status: 'complete',
          result: { gaps: ['11: missing-view-channel'] },
        });
        expect(await store.read()).toMatchObject({ failureStreak: 0 });
      } finally {
        await worker.stop();
      }
    }));

  it('pauses a periodic scan at its boundary without disabling future live writes', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      try {
        await worker.periodic('1', async () => false);
        expect(
          await connection
            .collection<{ _id: string; status: string }>('archive_periodic_runs')
            .findOne({ _id: 'current' }),
        ).toMatchObject({ status: 'partial', progress: { state: 'partial' } });
        const stopped = await worker.initialize('1');
        expect(stopped.publication.heartbeat).toBeUndefined();
        expect(stopped.publication.notifications).toBeUndefined();
        await worker.capture({
          eventId: 'paused-delete',
          guildId: '1',
          channelId: '10',
          messageId: '102',
          kind: 'delete',
          bulk: false,
          observedAt: Date.now(),
        });
        await worker.drainInbox('1');
        expect(
          await connection.collection<StoredMessage>('messages').findOne({ _id: '102' }),
        ).toHaveProperty('deletedAt');
        await worker.periodic('1', async () => true);
        expect(
          await connection.collection<StoredMessage>('messages').findOne({ _id: '101' }),
        ).toHaveProperty('content', 'hello');
      } finally {
        await worker.stop();
      }
    }));

  it('pauses within a reaction-heavy history page and resumes without advancing its checkpoint', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      let enabled = true;
      let reactionRequests = 0;
      const reactionCursors: (string | null)[] = [];
      vi.mocked(client.rest.get).mockImplementation(async (route, options) => {
        if (String(route).includes('/reactions/')) {
          reactionRequests += 1;
          reactionCursors.push(options?.query?.get('after') ?? null);
          enabled = false;
          return Array.from({ length: 100 }, (_, index) => ({ id: String(index + 1) }));
        }
        return [
          {
            ...rawMessage(),
            reactions: [
              { emoji: { name: 'test' }, count: 101, count_details: { normal: 101, burst: 0 } },
            ],
          },
        ];
      });
      try {
        await worker.periodic('1', async () => enabled);
        // Normal and burst requests may already be admitted, but neither may fetch another page.
        expect(reactionRequests).toBeGreaterThan(0);
        expect(reactionRequests).toBeLessThanOrEqual(2);
        expect(reactionCursors.every((cursor) => cursor === null)).toBe(true);
        const run = await connection.collection('archive_periodic_runs').findOne({});
        expect(run).toMatchObject({ status: 'partial' });
        const state = await worker.initialize('1');
        expect(state.reactions.generations.size).toBe(0);
        expect((await state.repos.channels.listChannels())[0]?.checkpoints?.periodic).toMatchObject(
          {
            complete: false,
            scanned: 0,
          },
        );
        vi.mocked(client.rest.get).mockResolvedValue([rawMessage()]);
        enabled = true;
        await worker.periodic('1', async () => enabled);
        expect(await connection.collection('archive_periodic_runs').findOne({})).toMatchObject({
          runId: run!['runId'],
          cutoff: run!['cutoff'],
          status: 'complete',
        });
      } finally {
        await worker.stop();
      }
    }));

  it("builds each guild's repositories and panel publisher once, through the injected factories", async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const archiveRepos = vi.fn(buildArchiveRepos);
      const publish = vi.fn(async (): Promise<ArchivePanelDelivery> => 'skipped');
      const backupNotifiers = vi.fn(() => ({ publish }));
      const { worker } = fixture(
        manager,
        rawMessage,
        undefined,
        {},
        {
          archiveRepos,
          backupNotifiers,
        },
      );
      try {
        const state = await worker.initialize('1');
        await worker.initialize('1');
        await worker.pollJobs('1');
        await worker.periodic('1');
        expect(archiveRepos).toHaveBeenCalledOnce();
        expect(archiveRepos).toHaveBeenCalledWith(state.conn);
        expect(backupNotifiers).toHaveBeenCalledOnce();
        expect(backupNotifiers).toHaveBeenCalledWith(archiveRepos.mock.results[0]?.value.control);
      } finally {
        await worker.stop();
      }
    }));

  it('backs up without a debug channel and records durable cutoff checkpoints', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const { worker } = fixture(manager);
      try {
        await worker.periodic('1');
        const stored = await connection
          .collection<StoredMessage>('messages')
          .findOne({ _id: '101' });
        expect(stored?.content).toBe('hello');
        expect(stored?.schemaVersion).toBe(3);
        const channel = await connection
          .collection('archive_channels')
          .findOne({ channelId: '10' });
        expect(channel?.checkpoints.periodic.complete).toBe(true);
        expect(channel?.checkpoints.periodic.cutoff).toBeTypeOf('number');
        expect(channel?.checkpoints['full-backup']).toBeUndefined();
        // Each finished pass leaves one record for `/archive status`.
        const run = await runs(connection).findOne({ _id: 'current' });
        expect(
          await connection.collection('archive_jobs').find({ command: 'periodic' }).toArray(),
        ).toEqual([
          expect.objectContaining({
            status: 'complete',
            runId: run?.runId,
            result: expect.objectContaining({ cutoff: run?.cutoff, issueCount: 0 }),
            finishedAt: expect.any(Number),
          }),
        ]);
      } finally {
        await worker.stop();
      }
    }));
  it('persists uncached deletes and cannot resurrect them from a later history observation', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const { worker } = fixture(manager);
      try {
        await worker.capture({
          eventId: 'delete:1',
          guildId: '1',
          channelId: '10',
          messageId: '101',
          kind: 'delete',
          bulk: false,
          observedAt: Date.now(),
        });
        await worker.drainInbox('1');
        await worker.periodic('1');
        const stored = await connection
          .collection<StoredMessage>('messages')
          .findOne({ _id: '101' });
        expect(stored?.deletedAt).toBeDefined();
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
      } finally {
        await worker.stop();
      }
    }));
  it('defaults both automated source lists to empty', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const { worker } = fixture(manager, () => ({
        ...rawMessage(),
        author: { id: '1000', username: 'bot', bot: true },
      }));
      try {
        await worker.periodic('1');
        expect(await connection.collection<StoredMessage>('messages').countDocuments()).toBe(0);
      } finally {
        await worker.stop();
      }
    }));
  it('resumes a partial periodic cutoff across worker restarts and then rescans the downtime incrementally', async () =>
    withFreshConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const first = fixture(manager);
      // Fails the source in both sweeps: a verification sweep that completes it would
      // clear its issue and complete the run.
      vi.mocked(first.client.rest.get)
        .mockRejectedValueOnce(new Error('temporary history failure'))
        .mockRejectedValueOnce(new Error('temporary history failure'));
      await first.worker.periodic('1');
      const interrupted = await connection.collection('archive_periodic_runs').findOne({});
      expect(interrupted).toMatchObject({ status: 'partial', full: true });
      await first.worker.stop();
      const downtimeFrom = (await continuityOf(connection))!.confirmedAt;
      const second = fixture(manager);
      try {
        await second.worker.periodic('1');
        const resumed = await connection.collection('archive_periodic_runs').findOne({});
        expect(resumed?.runId).toBe(interrupted?.runId);
        expect(resumed?.cutoff).toBe(interrupted?.cutoff);
        expect(resumed?.status).toBe('complete');
        // The resumed full run settles the full requirement but not the restart,
        // which its sources completed before the restart did not cover.
        expect(await continuityOf(connection)).toMatchObject({
          fullRequired: false,
          breaks: [{ index: 1, start: downtimeFrom, channelId: null }],
        });
        // A watermark newer than the downtime must not hide changes made during it.
        await setWatermark(connection, '10', Date.now() + 86_400_000);
        await advanceClock(resumed!.cutoff);
        await second.worker.periodic('1');
        const fresh = await runs(connection).findOne({ _id: 'current' });
        const rescanFrom = downtimeFrom - ARCHIVE_RESCAN_SAFETY_MS;
        expect(fresh?.runId).not.toBe(resumed?.runId);
        expect(fresh).toMatchObject({ status: 'complete', full: false, rescanFrom });
        expect((await checkpointOf(connection, '10'))?.['lower']).toBe(
          snowflakeAt(rescanFrom - 60 * 60_000),
        );
        expect(await continuityOf(connection)).toMatchObject({ breaks: [] });
        await advanceClock(fresh!.cutoff);
        await second.worker.periodic('1');
        expect(await runs(connection).findOne({ _id: 'current' })).not.toHaveProperty('rescanFrom');
      } finally {
        await second.worker.stop();
      }
    }));
});
