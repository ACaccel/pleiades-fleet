import { describe, expect, it, vi } from 'vitest';
import { createPermissionRankPolicy } from '../../../../src/core/plugin';
import { LinkPreviewProviderRegistry } from '../../../../src/infra/link-preview';
import { parseSocialLinkPreviewConfig } from '../../../../src/plugins/social-link-preview/config';
import {
  handleSocialPreviewMessage,
  previewOptions,
} from '../../../../src/plugins/social-link-preview/internal/message-create';
import { runSocialLinkPreview } from '../../../../src/plugins/social-link-preview/internal/orchestrator';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { buildPluginContext } from '../../../fixtures/runtime';

vi.mock('../../../../src/plugins/social-link-preview/internal/orchestrator', () => ({
  runSocialLinkPreview: vi.fn(async () => undefined),
}));

const config = parseSocialLinkPreviewConfig({
  enabled: true,
  twitterProxyHosts: ['tw.example'],
  instagramProxyHosts: ['ig.example'],
  threadsProxyHosts: ['th.example'],
  facebookProxyHosts: ['fb.example'],
  redditProxyHosts: ['rd.example'],
  bilibiliProxyHosts: ['bili.example'],
  maxUrlsPerMessage: 3,
  providers: ['twitter', 'instagram'],
});

describe('previewOptions', () => {
  it('uses the operator config when the guild has no preferences', () => {
    expect(previewOptions(config, undefined)).toEqual({ config });
  });

  it('narrows the config by the guild preferences', () => {
    const preferences = {
      originalMessageStrategy: 'leave' as const,
      maxUrlsPerMessage: 5,
      providers: ['twitter', 'reddit'],
      videoEnabled: false,
    };
    const options = previewOptions(config, preferences);
    expect(options.config).toMatchObject({
      originalMessageStrategy: preferences.originalMessageStrategy,
      maxUrlsPerMessage: 3,
    });
    expect([...(options.providers ?? [])]).toEqual(['twitter']);
    expect(options.videoEnabled).toBe(false);
    const open = previewOptions({ ...config, providers: undefined }, preferences);
    expect([...(open.providers ?? [])]).toEqual(['twitter', 'reddit']);
  });
});

describe('handleSocialPreviewMessage', () => {
  const message = (bot = false) =>
    buildMessage({
      author: { bot, id: '1' },
      client: { user: { id: '2' } },
      guildId: 'g1',
      channelId: 'c1',
      channel: { isSendable: () => true, parentId: null },
      guild: { channels: { cache: { get: () => undefined } } },
    });
  const deps = {
    config,
    allowedBotIds: new Set<string>(),
    registry: new LinkPreviewProviderRegistry([]),
    policy: () => createPermissionRankPolicy({}),
  };

  it('previews an admitted message with the plugin collaborators', async () => {
    const run = vi.mocked(runSocialLinkPreview);
    run.mockClear();
    const ctx = buildPluginContext();
    await handleSocialPreviewMessage(deps, ctx, message());
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ registry: deps.registry, config, logger: ctx.logger }),
      expect.anything(),
    );
  });

  it('counts each posted preview as a use by the author, never by an allow-listed bot', async () => {
    const run = vi.mocked(runSocialLinkPreview);
    const usage = { record: vi.fn(), recordMessage: vi.fn() };
    const post = async (bot: boolean): Promise<void> => {
      run.mockImplementationOnce(async (options) => options.onPosted?.('preview:twitter'));
      await handleSocialPreviewMessage(
        { ...deps, usage, allowedBotIds: new Set(['1']) },
        buildPluginContext(),
        message(bot),
      );
    };
    await post(false);
    await post(true);
    expect(usage.record.mock.calls).toEqual([
      ['g1', 'preview:twitter', '1'],
      ['g1', 'preview:twitter', undefined],
    ]);
  });

  it('retries a video-less preview only while previews stay wanted for the message', async () => {
    const run = vi.mocked(runSocialLinkPreview);
    const videoRetry = { schedule: vi.fn() };
    const provider = (name: 'instagram' | 'reddit') => ({
      name,
      canHandle: () => true,
      build: vi.fn(),
    });
    const url = new URL('https://www.instagram.com/reel/abc/');
    const reply = buildMessage({ id: 'r1' });
    const original = message();
    run.mockImplementationOnce(async (options) => {
      options.scheduleVideoRetry?.({ reply, provider: provider('instagram'), url });
      options.scheduleVideoRetry?.({ reply, provider: provider('reddit'), url });
    });
    let enabled = true;
    const settings = {
      get: () => ({
        settings: {
          socialPreview: {
            originalMessageStrategy: 'suppress' as const,
            maxUrlsPerMessage: 1,
            providers: ['instagram', 'reddit'],
            videoEnabled: true,
          },
        },
      }),
      isEnabled: () => enabled,
    };
    await handleSocialPreviewMessage(
      { ...deps, settings: settings as never, videoRetry },
      buildPluginContext(),
      original,
    );

    const [allowed, notConfigured] = videoRetry.schedule.mock.calls.map((call) => call[0]);
    expect(allowed).toMatchObject({ reply, url });
    expect(allowed.stillWanted()).toBe(true);
    // The operator config does not allow reddit, whatever the guild prefers.
    expect(notConfigured.stillWanted()).toBe(false);
    enabled = false;
    expect(allowed.stillWanted()).toBe(false);
  });

  it('skips a bot that is not allow-listed and a disabled feature', async () => {
    const run = vi.mocked(runSocialLinkPreview);
    run.mockClear();
    await handleSocialPreviewMessage(deps, buildPluginContext(), message(true));
    await handleSocialPreviewMessage(
      { ...deps, config: { ...config, enabled: false } },
      buildPluginContext(),
      message(),
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('logs and swallows a preview failure', async () => {
    vi.mocked(runSocialLinkPreview).mockRejectedValueOnce(new Error('boom'));
    const error = vi.fn();
    const ctx = buildPluginContext();
    const logger = { ...ctx.logger, child: () => ({ error }) } as unknown as typeof ctx.logger;
    await expect(
      handleSocialPreviewMessage(deps, { ...ctx, logger }, message()),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith({ err: expect.any(Error) }, 'errorLogger');
  });
});
