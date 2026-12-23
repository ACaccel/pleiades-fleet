/** msg-archive worker integration: Channel and thread records from Gateway events, and reaction chunk cleanup. */
import type * as StorageModule from '../../../src/infra/archive/storage-usage';
import { ChannelType } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { asGuildId } from '../../../src/core/ids';
import { ArchiveGatewayDecoder } from '../../../src/plugins/message-backup/runtime/gateway-event';
import { withFreshConnection, withIsolatedConnection } from '../helpers/mongo';
import { type StoredMessage } from '../../helpers/archive-worker-fixture';
import { collectChannels } from '../../../src/plugins/message-backup/internal/collect-channels';
import { fixture, rawMessage } from '../../helpers/archive-worker-integration';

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

describe('msg-archive channel records and reaction cleanup', () => {
  /** A cached guild channel whose `@everyone` visibility the test controls. */
  const cachedChannel = (
    fields: { id: string; name: string; type: ChannelType; parentId: string | null },
    everyone: { visible: boolean },
    parent?: unknown,
  ) => ({
    ...fields,
    parent: parent ?? null,
    guild: { roles: { everyone: 'everyone' } },
    isDMBased: () => false,
    isThread: () =>
      fields.type === ChannelType.PublicThread || fields.type === ChannelType.PrivateThread,
    permissionsFor: (target: unknown) => ({
      has: () => (target === 'everyone' ? everyone.visible : true),
    }),
  });

  it('creates records from channel and thread creation and follows a visibility change', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const decoder = new ArchiveGatewayDecoder('process');
      const everyone = { visible: true };
      const parent = cachedChannel(
        { id: '40', name: 'news', type: ChannelType.GuildText, parentId: '5' },
        everyone,
      );
      const thread = cachedChannel(
        { id: '41', name: 'thread', type: ChannelType.PublicThread, parentId: '40' },
        everyone,
        parent,
      );
      client.channels.cache.set('40', parent as never);
      client.channels.cache.set('41', thread as never);
      const record = (channelId: string) =>
        connection
          .collection('archive_channels')
          .findOne({ channelId }, { projection: { _id: 0 } });
      const event = async (t: string, sequence: number, id: string) => {
        for (const decoded of decoder.decode(
          { t, s: sequence, d: { guild_id: '1', id } },
          0,
          Date.now(),
        ))
          await worker.capture(decoded);
      };
      try {
        await event('CHANNEL_CREATE', 2, '40');
        await event('THREAD_CREATE', 3, '41');
        expect(await record('40')).toMatchObject({
          name: 'news',
          type: ChannelType.GuildText,
          parentId: '5',
          access: 'readable',
          everyoneCanView: true,
        });
        expect(await record('41')).toMatchObject({
          name: 'thread',
          type: ChannelType.PublicThread,
          parentId: '40',
          everyoneCanView: true,
        });
        everyone.visible = false;
        await event('CHANNEL_UPDATE', 4, '40');
        expect(await record('40')).toMatchObject({ everyoneCanView: false, access: 'readable' });
      } finally {
        await worker.stop();
      }
    }));

  it('records everyone visibility in discovery, uncached threads through their parent', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const parent = cachedChannel(
        { id: '10', name: 'room', type: ChannelType.GuildText, parentId: null },
        { visible: true },
      );
      Object.assign(client.guilds, {
        fetch: async () => ({ id: '1', channels: { cache: new Map([['10', parent]]) } }),
      });
      vi.mocked(collectChannels).mockResolvedValue({
        channels: [{ id: '10', name: 'room', type: ChannelType.GuildText, parentId: null }],
        liveChannelIds: new Set(['10', '31', '32']),
        gaps: [],
        complete: true,
        locations: [
          { id: '10', name: 'room', type: ChannelType.GuildText, passes: ['channels'] },
          {
            id: '31',
            name: 'open',
            type: ChannelType.PublicThread,
            parentId: '10',
            passes: ['threads'],
          },
          {
            id: '32',
            name: 'closed',
            type: ChannelType.PrivateThread,
            parentId: '10',
            passes: ['threads'],
          },
        ],
      } as unknown as Awaited<ReturnType<typeof collectChannels>>);
      const visibility = async (channelId: string) =>
        (await connection.collection('archive_channels').findOne({ channelId }))?.[
          'everyoneCanView'
        ];
      try {
        await worker.periodic('1');
        expect(await visibility('10')).toBe(true);
        expect(await visibility('31')).toBe(true);
        expect(await visibility('32')).toBe(false);
      } finally {
        await worker.stop();
      }
    }));

  it("keeps an unknown author's content out of the inbox and drops the message once REST shows an unlisted bot", async () =>
    withFreshConnection(async (connection) => {
      let author: Record<string, unknown> = { id: '900', username: 'bot', bot: true };
      const { worker } = fixture(new StaticConnectionManager(connection), () => ({
        ...rawMessage(),
        id: '401',
        author,
        content: 'secret',
      }));
      const partial = (eventId: string) =>
        worker.capture({
          eventId,
          guildId: '1',
          channelId: '10',
          messageId: '401',
          kind: 'snapshot',
          observedAt: Date.now(),
          raw: { id: '401', channel_id: '10', content: 'secret', embeds: [{ title: 'secret' }] },
        });
      try {
        await partial('partial-1');
        const pending = await connection
          .collection('archive_inbox')
          .findOne({ eventId: 'partial-1' });
        expect(JSON.stringify(pending?.payload)).not.toContain('secret');
        await worker.drainInbox('1');
        expect(await connection.collection('messages').countDocuments()).toBe(0);
        // A human author is stored once REST names it.
        author = { id: '901', username: 'member', bot: false };
        await partial('partial-2');
        await worker.drainInbox('1');
        const stored = await connection
          .collection<StoredMessage>('messages')
          .findOne({ _id: '401' });
        expect(stored).toMatchObject({ content: 'secret', author: { id: '901' } });
        expect(stored).not.toHaveProperty('policy');
      } finally {
        await worker.stop();
      }
    }));

  it('reads no message for reactions on messages it does not hold or holds only as records', async () =>
    withFreshConnection(async (connection) => {
      const { worker, client } = fixture(new StaticConnectionManager(connection));
      const reaction = (eventId: string, messageId: string) =>
        worker.capture({
          eventId,
          guildId: '1',
          channelId: '10',
          messageId,
          kind: 'reaction',
          observedAt: Date.now(),
        });
      try {
        await worker.initialize('1');
        await connection.collection<StoredMessage>('messages').insertOne({
          _id: '501',
          schemaVersion: 3,
          channelId: '10',
          createdTimestamp: 1,
          observedAt: 1,
          author: { id: '900', bot: true },
          excludedFields: ['reactions'],
          policy: { version: '1', reason: 'interaction-record' },
        });
        await reaction('unknown-message', '500');
        await reaction('record', '501');
        await worker.drainInbox('1');
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
        expect(
          vi
            .mocked(client.rest.get)
            .mock.calls.filter(([route]) => String(route).includes('/messages/50')),
        ).toEqual([]);
        expect(
          await connection.collection<StoredMessage>('messages').findOne({ _id: '501' }),
        ).not.toHaveProperty('reactionsStaleAt');
      } finally {
        await worker.stop();
      }
    }));

  it.each([
    ['a legacy unique message index', 'index'],
    ['a document of an earlier schema', 'document'],
  ] as const)('stays in capture-only mode with %s', async (_label, legacy) =>
    // The legacy index would outlive the test in the shared database.
    withIsolatedConnection(async (connection) => {
      const manager = new StaticConnectionManager(connection);
      const conn = await manager.getConnection(asGuildId('1'));
      await conn.models.Message.createIndexes();
      if (legacy === 'index')
        await connection.collection('messages').createIndex({ messageId: 1 }, { unique: true });
      else await connection.collection('messages').insertOne({ messageId: '1', schemaVersion: 2 });
      const { worker } = fixture(manager);
      try {
        expect((await worker.initialize('1')).ready).toBe(false);
      } finally {
        await worker.stop();
      }
    }),
  );

  it('records an unknown thread from live capture and follows its rename, permission change and deletion', async () =>
    withFreshConnection(async (connection) => {
      const threadMessage = { ...rawMessage(), id: '301', channel_id: '30' };
      const { worker, client } = fixture(
        new StaticConnectionManager(connection),
        () => threadMessage,
      );
      const decoder = new ArchiveGatewayDecoder('process');
      const everyone = { visible: true };
      const parent = cachedChannel(
        { id: '10', name: 'room', type: ChannelType.GuildText, parentId: null },
        everyone,
      );
      const thread = cachedChannel(
        { id: '30', name: 'topic', type: ChannelType.PublicThread, parentId: '10' },
        everyone,
        parent,
      );
      client.channels.cache.set('10', parent as never);
      client.channels.cache.set('30', thread as never);
      const record = (channelId: string) =>
        connection
          .collection('archive_channels')
          .findOne({ channelId }, { projection: { _id: 0 } });
      const channelEvent = async (t: string, sequence: number, data: Record<string, unknown>) => {
        for (const event of decoder.decode(
          { t, s: sequence, d: { guild_id: '1', ...data } },
          0,
          Date.now(),
        ))
          await worker.capture(event);
      };
      try {
        await worker.capture({
          eventId: 'thread-message',
          guildId: '1',
          channelId: '30',
          messageId: '301',
          kind: 'snapshot',
          observedAt: Date.now(),
          raw: threadMessage,
        });
        await worker.drainInbox('1');
        expect(
          await connection.collection<StoredMessage>('messages').findOne({ _id: '301' }),
        ).toMatchObject({
          channelId: '30',
          content: 'hello',
        });
        expect(await record('30')).toMatchObject({
          name: 'topic',
          type: ChannelType.PublicThread,
          parentId: '10',
          access: 'readable',
          everyoneCanView: true,
        });
        // The thread left the cache; the event's own details rename it.
        client.channels.cache.delete('30');
        await channelEvent('THREAD_UPDATE', 2, {
          id: '30',
          name: 'renamed',
          type: ChannelType.PublicThread,
          parent_id: '10',
        });
        expect(await record('30')).toMatchObject({ name: 'renamed', access: 'readable' });
        everyone.visible = false;
        await channelEvent('CHANNEL_UPDATE', 3, { id: '10', name: 'room' });
        expect(await record('10')).toMatchObject({ name: 'room', everyoneCanView: false });
        await channelEvent('THREAD_DELETE', 4, {
          id: '30',
          type: ChannelType.PublicThread,
          parent_id: '10',
        });
        // Deleted channels keep their name and parent for readers.
        expect(await record('30')).toMatchObject({
          name: 'renamed',
          parentId: '10',
          access: 'deleted',
          everyoneCanView: true,
        });
        expect(await connection.collection('archive_inbox').countDocuments()).toBe(0);
      } finally {
        await worker.stop();
      }
    }));

  it('deletes old membership chunks no message references when no backup is running', async () =>
    withFreshConnection(async (connection) => {
      const { worker } = fixture(new StaticConnectionManager(connection));
      const chunk = (generation: string, observedAt: number) => ({
        messageId: '999',
        channelId: '10',
        emojiKey: '👍',
        type: 0,
        generation,
        chunk: 0,
        userIds: ['1'],
        observedAt,
      });
      try {
        await worker.initialize('1');
        await connection
          .collection('archive_reactions')
          .insertMany([chunk('orphan', Date.now() - 2 * 86_400_000), chunk('fresh', Date.now())]);
        await worker.pollJobs('1');
        expect(
          (await connection.collection('archive_reactions').find({}).toArray()).map(
            (entry) => entry.generation,
          ),
        ).toEqual(['fresh']);
      } finally {
        await worker.stop();
      }
    }));
});
