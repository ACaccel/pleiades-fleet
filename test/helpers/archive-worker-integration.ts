/**
 * Shared fixtures of the msg-archive worker integration files: raw Discord
 * payloads, the worker fixture over a stubbed REST client, and readers for
 * the archive collections. Each test file still declares its own `vi.mock`
 * of channel collection and storage sampling, which Vitest hoists per file.
 */
import { type Client } from 'discord.js';
import { expect, vi } from 'vitest';
import { type ConnectionManager } from '../../src/infra/mongo/connection-manager';
import type { ArchiveWorker } from '../../src/plugins/message-backup/runtime/worker';
import type {
  ArchiveGatewayContinuity,
  ArchiveJob,
  ArchivePeriodicRun,
} from '../../src/core/archive/types';
import type { Connection } from 'mongoose';
import { buildArchiveWorker, stubArchiveInventory } from './archive-worker-fixture';

export const rawMessage = () => ({
  id: '101',
  guild_id: '1',
  channel_id: '10',
  author: { id: '1000', username: 'human', bot: false },
  content: 'hello',
  timestamp: '2020-01-01T00:00:00Z',
  attachments: [],
  embeds: [],
  reactions: [],
});
/** Message 100 is the periodic panel; history pages and single reads return `read()`. */
export const restRead = (read: () => Record<string, unknown>) => async (route: string) =>
  route === '/channels/10/messages/100'
    ? { embeds: [], components: [] }
    : route.endsWith('/messages')
      ? [read()]
      : read();
export const fixture = (
  manager: ConnectionManager,
  read: () => Record<string, unknown> = rawMessage,
  notifications?: {
    send: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    delete?: ReturnType<typeof vi.fn>;
  },
  config: Record<string, unknown> = {},
  extra: Partial<ConstructorParameters<typeof ArchiveWorker>[0]> = {},
) => {
  stubArchiveInventory();
  const { worker, client, logger } = buildArchiveWorker({
    connections: manager,
    get: restRead(read),
    patch: notifications?.patch,
    delete: notifications?.delete,
    channel:
      notifications === undefined
        ? undefined
        : { id: '10', isSendable: () => true, send: notifications.send },
    config,
    worker: extra,
  });
  return { worker, client, logger };
};

export const runs = (connection: Connection) =>
  connection.collection<ArchivePeriodicRun>('archive_periodic_runs');
export const inventory = (
  channels: { id: string; name: string }[],
  gaps: { pass: string; channelId?: string; reason: string }[] = [],
  hidden: { id: string; name: string }[] = [],
) => stubArchiveInventory({ readable: channels, gaps, hidden });

export type Db = Connection;
/** Snowflake of the first possible message at `timestamp`. */
export const snowflakeAt = (timestamp: number) =>
  (BigInt(timestamp - 1420070400000) << 22n).toString();
export const setWatermark = (connection: Db, channelId: string, timestamp: number) =>
  connection
    .collection('fetches')
    .updateOne({ channelID: channelId }, { $set: { lastMessageID: snowflakeAt(timestamp) } });
export const continuityOf = (connection: Db) =>
  connection
    .collection<ArchiveGatewayContinuity & { _id: string }>('archive_gateway_continuity')
    .findOne({ _id: 'current' }, { projection: { _id: 0 } });
export const checkpointOf = async (
  connection: Db,
  channelId: string,
  kind: 'periodic' | 'full-backup' = 'periodic',
) =>
  (
    (await connection.collection('archive_channels').findOne({ channelId }))?.['checkpoints'] as
      Record<string, Record<string, unknown>> | undefined
  )?.[kind];
/** A queued full backup as the control service creates it. */
export const queueFullBackup = (connection: Db, requestId = 'backup', cutoff = Date.now()) =>
  connection.collection<ArchiveJob & { _id: string }>('archive_jobs').insertOne({
    _id: `1:${requestId}`,
    jobId: `1:${requestId}`,
    requestId,
    guildId: '1',
    command: 'full-backup',
    options: { cutoff },
    runId: `full:${requestId}`,
    status: 'queued',
    cancelRequested: false,
    activeSlot: 'full-backup',
    createdAt: Date.now(),
  });
/** Waits until the wall clock passes a recorded cutoff so the next run's cutoff is newer. */
export const advanceClock = (cutoff: number) =>
  vi.waitFor(() => expect(Date.now()).toBeGreaterThan(cutoff));
/** History reads for channel 10 fail while `failing` is set; channel 20 returns one message. */
export const failingHistory = (client: Client, failing = true) => {
  const control = { failing };
  vi.mocked(client.rest.get).mockImplementation(async (route) => {
    if (route === '/channels/10/messages') {
      if (control.failing) throw new Error('temporary history failure');
      return [rawMessage()];
    }
    if (route === '/channels/20/messages')
      return [{ ...rawMessage(), id: '201', channel_id: '20' }];
    if (String(route).endsWith('/messages')) return [];
    return rawMessage();
  });
  return control;
};
