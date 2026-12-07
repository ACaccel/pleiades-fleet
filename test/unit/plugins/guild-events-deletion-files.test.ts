/* eslint-disable import-x/first */
/**
 * Deletion cards upload the bot's archived copies instead of linking CDN URLs
 * that Discord purges. Covers the pure planning (limits, names) and the
 * `messageDelete` handler end to end: uploaded and referenced via
 * `attachment://`, mixed cached/uncached, oversize and count fallbacks, and the
 * retry without files when the upload is rejected.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cache: {
    store: vi.fn(async () => undefined),
    archiveCached: vi.fn(async (_guildId: string, _messageId: string): Promise<unknown[]> => []),
    sweepExpired: vi.fn(async () => 0),
  },
}));

vi.mock('@core/logger', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  logGuildEvent: vi.fn(),
}));

vi.mock('../../../src/infra/discord', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  archiveDeletedAttachments: vi.fn(async () => undefined),
  createAttachmentCache: vi.fn(() => mocks.cache),
}));

import {
  AttachmentBuilder,
  Collection,
  ComponentType,
  GuildPremiumTier,
  type Channel,
  type Message,
} from 'discord.js';

import { archiveDeletedAttachments, type ArchivedFile } from '../../../src/infra/discord';
import { createGuildEventsPlugin } from '../../../src/plugins/guild-events';
import {
  MAX_UPLOAD_FILES,
  planUploads,
  prepareDeletionFiles,
  uploadLimitsFor,
  uploadNameFor,
} from '../../../src/plugins/guild-events/deletion-files';
import { createPermissionRankPolicy } from '../../../src/core/plugin';
import type { GuildRegistry } from '../../../src/bot/guild-registry';
import { createContainer } from '../../../src/core/ioc';
import { TOKENS } from '../../../src/bot/tokens';
import { buildSendableChannel } from '../../fixtures/discord/channel-builder';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { GUILD_EVENTS_BOT_ID } from '../../fixtures/guild-events-context';
import { buildPluginContext, silentLogger } from '../../fixtures/runtime';
import { ofType, texts, topLevel } from '../../helpers/v2-message';

const MIB = 1024 * 1024;

const archivedFile = (
  id: string,
  name: string,
  size = 1,
  read: () => Promise<Buffer> = async () => Buffer.from(`bytes of ${id}`),
): ArchivedFile => ({
  attachmentId: id,
  name,
  size,
  path: `/archive/${id}-${name}`,
  read,
});

describe('uploadNameFor', () => {
  it('keeps an ASCII name readable behind a unique index', () => {
    expect(uploadNameFor(1, 'holiday photo (1).PNG')).toBe('1_holiday_photo_1.PNG');
  });

  it('falls back to a generic stem when nothing ASCII-safe is left', () => {
    expect(uploadNameFor(3, '照片.png')).toBe('3_file.png');
    expect(uploadNameFor(4, '照片')).toBe('4_file');
  });

  it('removes separators and traversal so the name is a single safe token', () => {
    const name = uploadNameFor(2, '../../etc/passwd.txt');
    expect(name).toBe('2_etc_passwd.txt');
    expect(name).toMatch(/^[A-Za-z0-9_.-]+$/);
  });

  it('bounds the stem and the extension', () => {
    const name = uploadNameFor(5, `${'a'.repeat(200)}.${'b'.repeat(40)}`);
    expect(name.length).toBeLessThanOrEqual(2 + 48 + 1 + 10);
  });

  it('is unique per index even for identical names', () => {
    expect(uploadNameFor(1, 'a.png')).not.toBe(uploadNameFor(2, 'a.png'));
  });
});

describe('uploadLimitsFor', () => {
  it('uses 10 MiB per file and 25 MiB per message below tier 2', () => {
    for (const tier of [undefined, GuildPremiumTier.None, GuildPremiumTier.Tier1]) {
      expect(uploadLimitsFor(tier)).toEqual({
        maxFiles: MAX_UPLOAD_FILES,
        maxFileBytes: 10 * MIB,
        maxTotalBytes: 25 * MIB,
      });
    }
  });

  it('raises the limits with the boost tier', () => {
    expect(uploadLimitsFor(GuildPremiumTier.Tier2)).toMatchObject({
      maxFileBytes: 50 * MIB,
      maxTotalBytes: 50 * MIB,
    });
    expect(uploadLimitsFor(GuildPremiumTier.Tier3)).toMatchObject({
      maxFileBytes: 100 * MIB,
      maxTotalBytes: 100 * MIB,
    });
  });
});

describe('planUploads', () => {
  const limits = uploadLimitsFor(undefined);

  it('skips an oversized file and still takes the smaller ones after it', () => {
    const plan = planUploads(
      [archivedFile('1', 'big.bin', 11 * MIB), archivedFile('2', 'small.bin', 1)],
      limits,
    );
    expect(plan.map((p) => p.file.name)).toEqual(['small.bin']);
  });

  it('stops at the per-message total', () => {
    const plan = planUploads(
      ['1', '2', '3'].map((id) => archivedFile(id, `${id}.bin`, 9 * MIB)),
      limits,
    );
    expect(plan).toHaveLength(2);
  });

  it('stops at ten files', () => {
    const files = Array.from({ length: 12 }, (_, i) => archivedFile(String(i), `${String(i)}.png`));
    expect(planUploads(files, limits)).toHaveLength(10);
  });

  it('gives same-named files distinct upload names', () => {
    const plan = planUploads([archivedFile('1', 'a.png'), archivedFile('2', 'a.png')], limits);
    expect(new Set(plan.map((p) => p.uploadName)).size).toBe(2);
  });
});

describe('prepareDeletionFiles', () => {
  const limits = uploadLimitsFor(undefined);
  const listed = (id: string, name: string, contentType: string | null = 'image/png') => ({
    id,
    name,
    url: `https://cdn.test/${id}/${name}`,
    contentType,
  });

  it('marks matched attachments with the upload name and attaches the bytes', async () => {
    const result = await prepareDeletionFiles(
      [listed('1', 'a.png')],
      [archivedFile('1', 'a.png')],
      limits,
    );
    expect(result.attachments).toEqual([
      {
        name: 'a.png',
        url: 'https://cdn.test/1/a.png',
        contentType: 'image/png',
        uploadName: '1_a.png',
      },
    ]);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toBeInstanceOf(AttachmentBuilder);
    expect(result.files[0]?.name).toBe('1_a.png');
    expect(result.files[0]?.description).toBe('a.png');
  });

  it('keeps the CDN link for an attachment with no archived copy', async () => {
    const result = await prepareDeletionFiles(
      [listed('1', 'a.png'), listed('2', 'b.png')],
      [archivedFile('2', 'b.png')],
      limits,
    );
    expect(result.attachments.map((a) => a.uploadName)).toEqual([undefined, '1_b.png']);
    expect(result.attachments[0]?.url).toBe('https://cdn.test/1/a.png');
  });

  it('treats an archived copy that cannot be read as not uploaded', async () => {
    const result = await prepareDeletionFiles(
      [listed('1', 'a.png')],
      [
        archivedFile('1', 'a.png', 1, async () => {
          throw new Error('gone');
        }),
      ],
      limits,
    );
    expect(result.files).toEqual([]);
    expect(result.attachments[0]?.uploadName).toBeUndefined();
  });

  it('still uploads a copy the message no longer lists, guessing images from the extension', async () => {
    const result = await prepareDeletionFiles(
      [],
      [archivedFile('9', 'pic.JPG'), archivedFile('8', 'doc.pdf')],
      limits,
    );
    expect(result.attachments).toEqual([
      expect.objectContaining({ name: 'pic.JPG', url: undefined, contentType: 'image/jpeg' }),
      expect.objectContaining({ name: 'doc.pdf', url: undefined, contentType: null }),
    ]);
    expect(result.files).toHaveLength(2);
  });

  it('follows the message attachment order, not the directory order', async () => {
    const result = await prepareDeletionFiles(
      [listed('2', 'b.png'), listed('1', 'a.png')],
      [archivedFile('1', 'a.png'), archivedFile('2', 'b.png')],
      limits,
    );
    expect(result.files.map((f) => f.name)).toEqual(['1_b.png', '2_a.png']);
  });
});

describe('guild-events messageDelete card files', () => {
  const silent = silentLogger();
  const channelFake = buildSendableChannel();
  const send = channelFake.send;

  const registryWith = (channel: Channel): GuildRegistry => ({
    getRepos: () => undefined,
    getChannel: (_guildId: string, name: string) => (name === 'event' ? channel : undefined),
    listGuildIds: () => [],
  });

  const fire = async (
    msg: Message,
    policy = createPermissionRankPolicy({}),
    channel: Channel = channelFake.channel,
  ): Promise<void> => {
    const plugin = createGuildEventsPlugin(undefined, { botId: GUILD_EVENTS_BOT_ID });
    const container = createContainer();
    container.registerSingleton(TOKENS.Logger, () => silent);
    container.registerSingleton(TOKENS.GuildRegistry, () => registryWith(channel));
    container.registerSingleton(TOKENS.PermissionRankPolicy, () => policy);
    container.registerSingleton(TOKENS.GuildOnboardingPort, () => ({
      onboardGuild: async () => ({
        guildId: 'g1',
        databaseConnected: true,
        commandsRegistered: true,
      }),
    }));
    const ctx = buildPluginContext({ logger: silent, resolve: container.resolve.bind(container) });
    await plugin.init?.(ctx);
    await plugin.events?.messageDelete?.(ctx, msg as never);
  };

  type Listed = { id: string; name: string; url: string; contentType: string | null };
  const image = (id: string, name = `${id}.png`): Listed => ({
    id,
    name,
    url: `https://cdn.test/${id}/${name}`,
    contentType: 'image/png',
  });

  const deleted = (
    attachments: readonly Listed[],
    premiumTier: GuildPremiumTier = GuildPremiumTier.None,
  ): Message =>
    buildMessage({
      id: 'm1',
      content: 'bye',
      guild: {
        id: 'g1',
        name: 'Guild',
        premiumTier,
        channels: { cache: { get: () => undefined } },
      },
      channel: { id: 'public', parentId: null },
      attachments: new Collection(attachments.map((a) => [a.id, a])),
    });

  const sentCard = (call = 0) => {
    const payload = send.mock.calls[call]?.[0] as { files?: AttachmentBuilder[] } | undefined;
    if (payload === undefined) throw new Error('no card sent');
    return { files: payload.files ?? [], components: topLevel(payload as never) };
  };

  const galleryUrls = (call = 0): string[] =>
    ofType(sentCard(call).components, ComponentType.MediaGallery).flatMap(
      (gallery) => gallery.items?.map((item) => item.media.url) ?? [],
    );

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cache.archiveCached.mockResolvedValue([]);
    send.mockResolvedValue(channelFake.message);
  });

  it('uploads the archived images and references them with attachment://', async () => {
    mocks.cache.archiveCached.mockResolvedValue([
      archivedFile('1', '1.png'),
      archivedFile('2', '2.png'),
    ]);

    await fire(deleted([image('1'), image('2')]));

    expect(send).toHaveBeenCalledTimes(1);
    const card = sentCard();
    expect(card.files.map((f) => f.name)).toEqual(['1_1.png', '2_2.png']);
    expect(galleryUrls()).toEqual(['attachment://1_1.png', 'attachment://2_2.png']);
    expect(JSON.stringify(card.components)).not.toContain('cdn.test');
    expect(archiveDeletedAttachments).not.toHaveBeenCalled();
  });

  it('attaches a non-image copy as a file component and lists its original name', async () => {
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('1', 'Quarterly report.pdf')]);

    await fire(
      deleted([{ ...image('1', 'Quarterly report.pdf'), contentType: 'application/pdf' }]),
    );

    const card = sentCard();
    expect(card.files.map((f) => f.name)).toEqual(['1_Quarterly_report.pdf']);
    expect(ofType(card.components, ComponentType.File)).toEqual([
      expect.objectContaining({ file: { url: 'attachment://1_Quarterly_report.pdf' } }),
    ]);
    expect(texts(card.components).join('\n')).toContain('- Quarterly report.pdf');
  });

  it('mixes uploaded copies with CDN links for what was not cached, and says so', async () => {
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('2', '2.png')]);

    await fire(deleted([image('1'), image('2')]));

    const card = sentCard();
    expect(card.files.map((f) => f.name)).toEqual(['1_2.png']);
    // Uploaded copies first, the expiring link after them.
    expect(galleryUrls()).toEqual(['attachment://1_2.png', 'https://cdn.test/1/1.png']);
    expect(texts(card.components).join('\n')).toContain('links_may_expire');
  });

  it('falls back to the link for a file over the size limit', async () => {
    mocks.cache.archiveCached.mockResolvedValue([
      archivedFile('1', '1.png', 11 * MIB),
      archivedFile('2', '2.png', 1),
    ]);

    await fire(deleted([image('1'), image('2')]));

    expect(sentCard().files.map((f) => f.name)).toEqual(['1_2.png']);
    expect(galleryUrls()).toEqual(['attachment://1_2.png', 'https://cdn.test/1/1.png']);
  });

  it('honours the larger limit of a boosted guild', async () => {
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('1', '1.png', 20 * MIB)]);

    await fire(deleted([image('1')], GuildPremiumTier.Tier2));

    expect(sentCard().files).toHaveLength(1);
  });

  it('uploads at most ten files and links the rest', async () => {
    const attachments = Array.from({ length: 12 }, (_, i) => image(String(100 + i)));
    mocks.cache.archiveCached.mockResolvedValue(attachments.map((a) => archivedFile(a.id, a.name)));

    await fire(deleted(attachments));

    const card = sentCard();
    expect(card.files).toHaveLength(10);
    expect(galleryUrls().every((url) => url.startsWith('attachment://'))).toBe(true);
    // The two that did not fit are still reachable through their links.
    const list = texts(card.components).join('\n');
    expect(list).toContain('(https://cdn.test/110/110.png)');
    expect(list).toContain('(https://cdn.test/111/111.png)');
  });

  it('retries once without files when the upload is rejected', async () => {
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('1', '1.png')]);
    send.mockRejectedValueOnce(
      Object.assign(new Error('Request entity too large'), { status: 413 }),
    );

    await fire(deleted([image('1')]));

    expect(send).toHaveBeenCalledTimes(2);
    expect(sentCard(0).files).toHaveLength(1);
    const retry = sentCard(1);
    expect(retry.files).toEqual([]);
    expect(galleryUrls(1)).toEqual(['https://cdn.test/1/1.png']);
  });

  it('gives up quietly when the retry fails as well, keeping the audit trail', async () => {
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('1', '1.png')]);
    send.mockRejectedValue(new Error('Missing Permissions'));

    await expect(fire(deleted([image('1')]))).resolves.toBeUndefined();

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends the plain link card when nothing was archived', async () => {
    await fire(deleted([image('1')]));

    expect(send).toHaveBeenCalledTimes(1);
    expect(sentCard().files).toEqual([]);
    expect(galleryUrls()).toEqual(['https://cdn.test/1/1.png']);
    expect(archiveDeletedAttachments).toHaveBeenCalledTimes(1);
  });

  it('falls back to the link when an archived copy cannot be read back', async () => {
    mocks.cache.archiveCached.mockResolvedValue([
      archivedFile('1', '1.png', 1, async () => {
        throw new Error('ENOENT');
      }),
    ]);

    await fire(deleted([image('1')]));

    expect(sentCard().files).toEqual([]);
    expect(galleryUrls()).toEqual(['https://cdn.test/1/1.png']);
  });

  it('uploads nothing and sends nothing for a rank-suppressed channel, yet still archives', async () => {
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('1', '1.png')]);
    const policy = createPermissionRankPolicy({ g1: { channels: { public: 1 } } });

    await fire(deleted([image('1')]), policy);

    expect(send).not.toHaveBeenCalled();
    expect(mocks.cache.archiveCached).toHaveBeenCalledWith('g1', 'm1');
  });

  it('sanitises names with non-ASCII characters and keeps the original visible', async () => {
    const name = '照片 final.png';
    mocks.cache.archiveCached.mockResolvedValue([archivedFile('1', name)]);

    await fire(deleted([image('1', name)]));

    const card = sentCard();
    expect(card.files.map((f) => f.name)).toEqual(['1_final.png']);
    expect(galleryUrls()).toEqual(['attachment://1_final.png']);
    expect(texts(card.components).join('\n')).toContain(name);
  });
});
