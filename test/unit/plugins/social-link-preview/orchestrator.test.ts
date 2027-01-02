/**
 * Unit tests for {@link runSocialLinkPreview}: provider routing, the
 * preview cap, and the silent-failure contract (Err logged + skipped,
 * null skipped, unmatched ignored, a withdrawn message ends the pass at
 * debug level) and reply recording for preview withdrawal. Uses a fake
 * registry and a fake Message that records replies and suppression calls.
 */
import { describe, expect, it, vi } from 'vitest';
import { DiscordAPIError, MessageFlags } from 'discord.js';

import { runSocialLinkPreview } from '../../../../src/plugins/social-link-preview/internal/orchestrator';
import type {
  Gallery,
  LinkPreviewProvider,
  LinkPreviewResult,
  LinkPreviewFailure,
} from '../../../../src/infra/link-preview';
import type { GalleryPageOutcome } from '../../../../src/application/gallery-reader/service';
import { ok, err, type Result } from '../../../../src/core/result';
import {
  createHostStats,
  invalidResponseError,
  LinkPreviewProviderRegistry,
} from '../../../../src/infra/link-preview';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { echoTranslator, silentLogger, spyLogger } from '../../../fixtures/runtime';

const translator = echoTranslator();

interface MessageOpts {
  /** Returns the error the n-th reply (1-based) rejects with, or `undefined` to let it send. */
  readonly failReply?: (attempt: number) => unknown;
}

const makeMessage = (content: string, opts: MessageOpts = {}) => {
  const replies: unknown[] = [];
  const calls = { suppress: 0 };
  let attempts = 0;
  const message = buildMessage({
    content,
    reply: vi.fn(async (payload: unknown) => {
      attempts += 1;
      const failure = opts.failReply?.(attempts);
      if (failure !== undefined) throw failure;
      replies.push(payload);
      return { id: `r${attempts}` };
    }),
    inGuild: () => true,
    client: { user: { id: 'bot' } },
    channel: { permissionsFor: () => ({ has: () => true }) },
    suppressEmbeds: vi.fn(async () => {
      calls.suppress += 1;
    }),
    delete: vi.fn(async () => {}),
  });
  return { message, replies, calls };
};

const stubProvider = (
  result: Result<LinkPreviewResult | null, LinkPreviewFailure>,
): LinkPreviewProvider => ({
  name: 'twitter',
  canHandle: () => true,
  build: vi.fn(async () => result),
});

const registryReturning = (
  provider: LinkPreviewProvider | undefined,
): LinkPreviewProviderRegistry =>
  new LinkPreviewProviderRegistry(provider === undefined ? [] : [provider]);

const config = {
  originalMessageStrategy: 'suppress' as const,
  timeoutMs: 1000,
  maxVideoBytes: 8 * 1024 * 1024,
  videoTimeoutMs: 15_000,
  maxUrlsPerMessage: 1,
};

const rewritten: LinkPreviewResult = {
  kind: 'rewritten-url',
  url: 'https://fxtwitter.com/a/status/1',
  sourceUrl: 'https://x.com/a/status/1',
};

describe('runSocialLinkPreview', () => {
  it('hands a proxy link posted without its expected video to the retry scheduler', async () => {
    const { message } = makeMessage('see https://x.com/a/status/1');
    const provider = stubProvider(ok({ ...rewritten, videoExpected: true }));
    const scheduleVideoRetry = vi.fn();
    await runSocialLinkPreview(
      {
        registry: registryReturning(provider),
        config,
        translator,
        logger: silentLogger(),
        scheduleVideoRetry,
      },
      message,
    );

    expect(scheduleVideoRetry).toHaveBeenCalledExactlyOnceWith({
      reply: { id: 'r1' },
      provider,
      url: new URL('https://x.com/a/status/1'),
    });
  });

  it('schedules no retry for a preview that is complete or was never posted', async () => {
    const scheduleVideoRetry = vi.fn();
    const run = async (result: LinkPreviewResult, opts: MessageOpts = {}): Promise<void> => {
      const { message } = makeMessage('see https://x.com/a/status/1', opts);
      await runSocialLinkPreview(
        {
          registry: registryReturning(stubProvider(ok(result))),
          config,
          translator,
          logger: silentLogger(),
          scheduleVideoRetry,
        },
        message,
      );
    };

    await run(rewritten);
    await run({ ...rewritten, videoExpected: true }, { failReply: () => new Error('send failed') });

    expect(scheduleVideoRetry).not.toHaveBeenCalled();
  });

  it('renders a preview and applies the suppress strategy on a match', async () => {
    const { message, replies, calls } = makeMessage('see https://x.com/a/status/1');
    const registry = registryReturning(stubProvider(ok(rewritten)));
    const onPosted = vi.fn();
    await runSocialLinkPreview(
      { registry, config, translator, logger: silentLogger(), onPosted },
      message,
    );

    expect(replies).toHaveLength(1);
    expect(calls.suppress).toBe(1);
    expect(onPosted).toHaveBeenCalledExactlyOnceWith('preview:twitter');
  });

  describe('a post its source marks as sensitive', () => {
    const post = async (preview: LinkPreviewResult, channel: Record<string, unknown>) => {
      const { message, replies } = makeMessage('see https://x.com/a/status/1');
      Object.assign(message, {
        channel: { permissionsFor: () => ({ has: () => true }), ...channel },
      });
      await runSocialLinkPreview(
        {
          registry: registryReturning(stubProvider(ok(preview))),
          config,
          translator,
          logger: silentLogger(),
        },
        message,
      );
      return replies.map((reply) => (reply as { content?: string }).content);
    };
    const sensitive: LinkPreviewResult = { ...rewritten, sensitive: true };
    const spoiler = '||https://fxtwitter.com/a/status/1||';
    const plain = 'https://fxtwitter.com/a/status/1';

    it.each([
      ['covers it in an ordinary channel', { isThread: () => false, nsfw: false }, spoiler],
      ['shows it in an age-restricted channel', { isThread: () => false, nsfw: true }, plain],
      [
        'shows it in a thread of an age-restricted channel',
        { isThread: () => true, parent: { nsfw: true } },
        plain,
      ],
      [
        'covers it in a thread whose parent is unknown',
        { isThread: () => true, parent: null },
        spoiler,
      ],
    ])('%s', async (_name, channel, content) => {
      expect(await post(sensitive, channel)).toEqual([content]);
    });

    it('shows an unmarked post as it is', async () => {
      expect(await post(rewritten, { isThread: () => false, nsfw: false })).toEqual([plain]);
    });
  });

  it('hands the provider a logger bound to the message, so a skip can be looked up', async () => {
    const { message } = makeMessage('see https://x.com/a/status/1');
    const provider = stubProvider(ok(null));
    const scoped = spyLogger();
    const logger = { ...spyLogger(), child: vi.fn(() => scoped) };
    await runSocialLinkPreview(
      { registry: registryReturning(provider), config, translator, logger },
      message,
    );

    expect(logger.child).toHaveBeenCalledExactlyOnceWith({
      guildId: message.guildId,
      channelId: message.channelId,
      messageId: message.id,
    });
    expect(provider.build).toHaveBeenCalledExactlyOnceWith(expect.any(URL), {
      timeoutMs: config.timeoutMs,
      logger: scoped,
    });
  });

  it('passes the proxy statistics collector on to the provider when it has one', async () => {
    const { message } = makeMessage('see https://x.com/a/status/1');
    const provider = stubProvider(ok(null));
    const hostStats = createHostStats();
    await runSocialLinkPreview(
      {
        registry: registryReturning(provider),
        config,
        translator,
        logger: silentLogger(),
        hostStats,
      },
      message,
    );

    expect(provider.build).toHaveBeenCalledExactlyOnceWith(
      expect.any(URL),
      expect.objectContaining({ hostStats }),
    );
  });

  it('does nothing when no provider matches', async () => {
    const { message, replies, calls } = makeMessage('see https://x.com/a/status/1');
    const registry = registryReturning(undefined);
    await runSocialLinkPreview({ registry, config, translator, logger: silentLogger() }, message);

    expect(replies).toHaveLength(0);
    expect(calls.suppress).toBe(0);
  });

  it('logs and skips a provider Err without replying', async () => {
    const { message, replies } = makeMessage('see https://x.com/a/status/1');
    const registry = registryReturning(stubProvider(err(invalidResponseError('twitter'))));
    const logger = spyLogger();
    const { error } = logger;
    const onPosted = vi.fn();
    await runSocialLinkPreview({ registry, config, translator, logger, onPosted }, message);

    expect(replies).toHaveLength(0);
    expect(error).toHaveBeenCalledTimes(1);
    expect(onPosted).not.toHaveBeenCalled();
  });

  it('skips silently when the provider returns null (matched but not previewable)', async () => {
    const { message, replies } = makeMessage('see https://x.com/a/status/1');
    const registry = registryReturning(stubProvider(ok(null)));
    const logger = spyLogger();
    const { error } = logger;
    await runSocialLinkPreview({ registry, config, translator, logger }, message);

    expect(replies).toHaveLength(0);
    expect(error).not.toHaveBeenCalled();
  });

  it('does nothing when the message has no URL', async () => {
    const { message, replies } = makeMessage('no links here');
    const registry = registryReturning(stubProvider(ok(rewritten)));
    await runSocialLinkPreview({ registry, config, translator, logger: silentLogger() }, message);
    expect(replies).toHaveLength(0);
  });

  it('caps previews at maxUrlsPerMessage', async () => {
    const { message, replies } = makeMessage('https://x.com/a/status/1 https://x.com/b/status/2');
    const registry = registryReturning(stubProvider(ok(rewritten)));
    await runSocialLinkPreview(
      { registry, config: { ...config, maxUrlsPerMessage: 1 }, translator, logger: silentLogger() },
      message,
    );
    expect(replies).toHaveLength(1);
  });

  it('renders up to maxUrlsPerMessage previews when several URLs match (cap as a floor)', async () => {
    const { message, replies, calls } = makeMessage(
      'https://x.com/a/status/1 https://x.com/b/status/2',
    );
    const registry = registryReturning(stubProvider(ok(rewritten)));
    await runSocialLinkPreview(
      { registry, config: { ...config, maxUrlsPerMessage: 2 }, translator, logger: silentLogger() },
      message,
    );
    expect(replies).toHaveLength(2);
    expect(calls.suppress).toBe(2);
  });

  it('isolates a reply failure on one URL so later URLs still preview', async () => {
    const { message, replies } = makeMessage('https://x.com/a/status/1 https://x.com/b/status/2', {
      failReply: (attempt) => (attempt === 1 ? new Error('rate limited') : undefined),
    });
    const registry = registryReturning(stubProvider(ok(rewritten)));
    const logger = spyLogger();
    const { error } = logger;
    await runSocialLinkPreview(
      { registry, config: { ...config, maxUrlsPerMessage: 2 }, translator, logger },
      message,
    );
    // First reply threw and was logged; the second URL still produced a preview.
    expect(replies).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('ends the pass at debug level when the message was deleted before the reply', async () => {
    const withdrawn = new DiscordAPIError(
      {
        message: 'Invalid Form Body',
        code: 50035,
        errors: {
          message_reference: {
            _errors: [{ code: 'MESSAGE_REFERENCE_UNKNOWN_MESSAGE', message: 'Unknown message' }],
          },
        },
      },
      50035,
      400,
      'POST',
      'https://discord.test/channels/c1/messages',
      {},
    );
    const { message, replies, calls } = makeMessage(
      'https://x.com/a/status/1 https://x.com/b/status/2',
      { failReply: () => withdrawn },
    );
    const provider = stubProvider(ok(rewritten));
    const registry = registryReturning(provider);
    const logger = spyLogger();
    const { error, debug } = logger;
    await runSocialLinkPreview(
      { registry, config: { ...config, maxUrlsPerMessage: 2 }, translator, logger },
      message,
    );
    // No preview, no suppression, no error line; the second URL was never probed.
    expect(replies).toHaveLength(0);
    expect(calls.suppress).toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(provider.build).toHaveBeenCalledTimes(1);
  });
});

describe('runSocialLinkPreview reply recording', () => {
  const recorder = () => ({ recordReply: vi.fn() });

  it('records each preview reply against the original message', async () => {
    const { message } = makeMessage('https://x.com/a/status/1 https://x.com/b/status/2');
    const withdrawal = recorder();
    await runSocialLinkPreview(
      {
        registry: registryReturning(stubProvider(ok(rewritten))),
        config: { ...config, maxUrlsPerMessage: 2 },
        translator,
        logger: silentLogger(),
        withdrawal,
      },
      message,
    );

    expect(withdrawal.recordReply.mock.calls).toEqual([
      [message, { id: 'r1' }],
      [message, { id: 'r2' }],
    ]);
  });

  it('records nothing when the strategy deletes the original itself', async () => {
    const { message, replies } = makeMessage('see https://x.com/a/status/1');
    const withdrawal = recorder();
    await runSocialLinkPreview(
      {
        registry: registryReturning(stubProvider(ok(rewritten))),
        config: { ...config, originalMessageStrategy: 'delete' },
        translator,
        logger: silentLogger(),
        withdrawal,
      },
      message,
    );

    expect(replies).toHaveLength(1);
    expect(withdrawal.recordReply).not.toHaveBeenCalled();
  });
});

describe('runSocialLinkPreview gallery links', () => {
  const gallery: Gallery = {
    source: 'nhentai',
    id: '1',
    url: 'https://nhentai.net/g/1/',
    title: 'Title',
    tags: [],
    pages: [{ urls: ['https://i1.nhentai.net/galleries/9/1.webp'] }],
  };
  const galleryResult: LinkPreviewResult = {
    kind: 'gallery',
    gallery,
    startPage: 1,
    sourceUrl: 'https://nhentai.net/g/1/',
  };
  const galleryProvider = (): LinkPreviewProvider => ({
    name: 'nhentai',
    canHandle: () => true,
    build: vi.fn(async () => ok(galleryResult)),
  });
  const fakeReader = (outcome: GalleryPageOutcome) => ({
    remember: vi.fn(),
    loadPage: vi.fn(async () => outcome),
  });
  const loaded: GalleryPageOutcome = {
    status: 'ok',
    gallery,
    page: 1,
    media: { kind: 'file', image: { data: Buffer.from([1]), extension: 'webp' } },
  };
  const galleryMessage = (nsfw: boolean) => {
    const built = makeMessage('https://nhentai.net/g/1/');
    Object.assign(built.message, {
      channel: { isThread: () => false, nsfw, permissionsFor: () => ({ has: () => true }) },
    });
    return built;
  };

  it('posts a reader message with the page attached in an age-restricted channel', async () => {
    const { message, replies, calls } = galleryMessage(true);
    const reader = fakeReader(loaded);
    const onPosted = vi.fn();
    const withdrawal = { recordReply: vi.fn() };
    await runSocialLinkPreview(
      {
        registry: registryReturning(galleryProvider()),
        config,
        translator,
        logger: silentLogger(),
        galleryReader: reader,
        withdrawal,
        onPosted,
      },
      message,
    );

    expect(onPosted).toHaveBeenCalledWith('gallery:open');
    expect(reader.remember).toHaveBeenCalledWith(gallery);
    expect(withdrawal.recordReply).toHaveBeenCalledWith(message, { id: 'r1' });
    expect(reader.loadPage).toHaveBeenCalledWith('nhentai', '1', 1);
    expect(replies).toHaveLength(1);
    expect((replies[0] as { files: unknown[] }).files).toHaveLength(1);
    // A V2 reader carries no content or embeds and never mentions anyone.
    const sent = replies[0] as { flags: number; allowedMentions: unknown; embeds?: unknown };
    expect(sent.flags).toBe(MessageFlags.IsComponentsV2);
    expect(sent.embeds).toBeUndefined();
    expect(sent.allowedMentions).toEqual({ parse: [] });
    expect(calls.suppress).toBe(1);
  });

  it('never fetches a gallery outside an age-restricted channel or without a reader', async () => {
    const provider = galleryProvider();
    const sfw = galleryMessage(false);
    await runSocialLinkPreview(
      {
        registry: registryReturning(provider),
        config,
        translator,
        logger: silentLogger(),
        galleryReader: fakeReader(loaded),
      },
      sfw.message,
    );
    const noReader = galleryMessage(true);
    await runSocialLinkPreview(
      { registry: registryReturning(provider), config, translator, logger: silentLogger() },
      noReader.message,
    );

    expect(provider.build).not.toHaveBeenCalled();
    expect(sfw.replies).toHaveLength(0);
    expect(noReader.replies).toHaveLength(0);
  });

  it('leaves the original message alone when the page cannot be loaded', async () => {
    const { message, replies, calls } = galleryMessage(true);
    const onPosted = vi.fn();
    await runSocialLinkPreview(
      {
        registry: registryReturning(galleryProvider()),
        config,
        translator,
        logger: silentLogger(),
        galleryReader: fakeReader({ status: 'unavailable' }),
        onPosted,
      },
      message,
    );

    expect(onPosted).not.toHaveBeenCalled();
    expect(replies).toHaveLength(0);
    expect(calls.suppress).toBe(0);
  });
});
