import { describe, expect, it, vi } from 'vitest';

import type { BufferedUsageRecorder } from '../../../src/application/usage';
import { TOKENS } from '../../../src/bot/tokens';
import { createUsagePlugin } from '../../../src/plugins/usage';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { buildPluginContext } from '../../fixtures/runtime';

const fakeRecorder = () =>
  ({
    record: vi.fn(),
    recordMessage: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
    flush: vi.fn(async () => undefined),
  }) as unknown as BufferedUsageRecorder & {
    readonly recordMessage: ReturnType<typeof vi.fn>;
    readonly start: ReturnType<typeof vi.fn>;
    readonly stop: ReturnType<typeof vi.fn>;
  };

const fakeClient = (ready = true) => ({
  isReady: () => ready,
  user: { username: 'Nijika' },
  guilds: { cache: new Map([['g1', { id: 'g1', name: 'Guild One' }]]) },
});

const presenceSetup = async (getConnection = vi.fn()) => {
  const replaceOne = vi.fn(() => ({ exec: async () => undefined }));
  getConnection.mockResolvedValue({ models: { BotPresence: { replaceOne } } });
  const ctx = buildPluginContext({
    services: [
      [TOKENS.ConnectionManager, { getConnection }],
      [TOKENS.DiscordClient, fakeClient()],
    ],
  });
  const plugin = createUsagePlugin({
    recorder: undefined,
    presence: {
      hubGuildId: '123456789012345678',
      botId: 'bot-1',
      botKey: () => 'nijika',
      usageEnabled: false,
      logDirAvailable: true,
    },
  });
  await plugin.init?.(ctx);
  return { plugin, ctx, replaceOne, getConnection };
};

describe('usage plugin', () => {
  it('counts human guild messages', async () => {
    const recorder = fakeRecorder();
    const plugin = createUsagePlugin({ recorder, presence: undefined });
    const ctx = buildPluginContext();
    const handler = plugin.events!.messageCreate!;
    await handler(ctx, buildMessage({ webhookId: null, system: false }) as never);
    expect(recorder.recordMessage).toHaveBeenCalledWith('g1', 'u1');
  });

  it.each([
    ['a bot', { author: { id: 'b1', bot: true }, webhookId: null, system: false }],
    ['a webhook', { webhookId: 'w1', system: false }],
    ['a system message', { webhookId: null, system: true }],
    ['a direct message', { guildId: null, webhookId: null, system: false }],
  ])('skips %s', async (_label, fields) => {
    const recorder = fakeRecorder();
    const plugin = createUsagePlugin({ recorder, presence: undefined });
    await plugin.events!.messageCreate!(buildPluginContext(), buildMessage(fields) as never);
    expect(recorder.recordMessage).not.toHaveBeenCalled();
  });

  it('starts the recorder and flushes it on shutdown', async () => {
    const recorder = fakeRecorder();
    const plugin = createUsagePlugin({ recorder, presence: undefined });
    const ctx = buildPluginContext();
    await plugin.start?.(ctx);
    expect(recorder.start).toHaveBeenCalled();
    await plugin.onShutdown?.(ctx);
    expect(recorder.stop).toHaveBeenCalledWith(5_000);
  });

  it('subscribes to nothing when it neither records nor publishes', () => {
    const plugin = createUsagePlugin({ recorder: undefined, presence: undefined });
    expect(Object.keys(plugin.events ?? {})).toEqual([]);
  });

  it('publishes the bot presence on ready and when guilds change', async () => {
    const { plugin, ctx, replaceOne, getConnection } = await presenceSetup();
    await plugin.onReady?.(ctx);
    await vi.waitFor(() => expect(replaceOne).toHaveBeenCalledOnce());
    expect(getConnection).toHaveBeenCalledWith('123456789012345678');
    expect(replaceOne).toHaveBeenCalledWith(
      { bot: 'bot-1' },
      expect.objectContaining({
        bot: 'bot-1',
        key: 'nijika',
        name: 'Nijika',
        guilds: [{ id: 'g1', name: 'Guild One' }],
        logDirAvailable: true,
        usageEnabled: false,
      }),
      { upsert: true },
    );
    await plugin.events!.guildDelete!(ctx, {} as never);
    await vi.waitFor(() => expect(replaceOne).toHaveBeenCalledTimes(2));
    await plugin.onShutdown?.(ctx);
  });

  it('keeps running when the hub database cannot be opened', async () => {
    const getConnection = vi.fn();
    const { plugin, ctx } = await presenceSetup(getConnection);
    getConnection.mockReset();
    getConnection.mockRejectedValue(new Error('hub unavailable'));
    await expect(plugin.onReady?.(ctx)).resolves.toBeUndefined();
    await plugin.onShutdown?.(ctx);
  });
});
