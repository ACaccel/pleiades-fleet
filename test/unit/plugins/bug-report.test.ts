import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TOKENS } from '../../../src/bot/tokens';
import { relayAdminMessage, relayReporterDm } from '../../../src/application/bug-report/relay';
import { verifyHub } from '../../../src/application/bug-report/tickets';
import { createBugReportPlugin } from '../../../src/plugins/bug-report';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { buildPluginContext } from '../../fixtures/runtime';

vi.mock('../../../src/application/bug-report/relay', () => ({
  relayAdminMessage: vi.fn(async () => undefined),
  relayReporterDm: vi.fn(async () => undefined),
}));
vi.mock('../../../src/application/bug-report/tickets', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  verifyHub: vi.fn(async () => undefined),
}));

const HUB = { guildId: '100000000000000001', channelId: '100000000000000002' };

const configured = (userId: string | null = 'bot-user') => {
  const client = { user: userId === null ? null : { id: userId } };
  const connections = { getConnection: vi.fn() };
  const ctx = buildPluginContext({
    services: [
      [TOKENS.DiscordClient, client],
      [TOKENS.ConnectionManager, connections],
    ],
  });
  const isAdmin = vi.fn(() => true);
  const plugin = createBugReportPlugin({
    config: { hub: HUB },
    isAdmin,
    label: () => 'Nijika',
  });
  return { plugin, ctx, client, isAdmin };
};

beforeEach(() => {
  vi.mocked(verifyHub).mockClear();
  vi.mocked(relayAdminMessage).mockClear();
  vi.mocked(relayReporterDm).mockClear();
});

describe('bug-report plugin', () => {
  it('does nothing for a bot without a bug_report block', async () => {
    const resolve = vi.fn();
    const ctx = buildPluginContext({ resolve });
    const plugin = createBugReportPlugin({
      config: undefined,
      isAdmin: () => false,
      label: () => 'Bot',
    });

    await plugin.onReady?.(ctx);
    await plugin.events?.messageCreate?.(
      ctx,
      buildMessage({ author: { bot: false }, guildId: null }) as never,
    );

    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects a malformed block when the bot is built', () => {
    expect(() =>
      createBugReportPlugin({
        config: { hub: { guildId: 'x' } },
        isAdmin: () => false,
        label: () => '',
      }),
    ).toThrow();
  });
});

describe('bug-report plugin with a hub', () => {
  it('verifies the hub on ready with the bot identity and its persona label', async () => {
    const { plugin, ctx, client, isAdmin } = configured();
    await plugin.onReady?.(ctx);
    expect(verifyHub).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        client,
        botId: 'bot-user',
        botLabel: 'Nijika',
        config: expect.objectContaining({ hub: HUB }),
        translator: ctx.translator,
        logger: ctx.logger,
        isAdmin,
      }),
    );
  });

  it('uses an empty bot id until the client has logged in', async () => {
    const { plugin, ctx } = configured(null);
    await plugin.onReady?.(ctx);
    expect(vi.mocked(verifyHub).mock.calls[0]![0].botId).toBe('');
  });

  it('relays a direct message from a person to its ticket', async () => {
    const { plugin, ctx } = configured();
    const message = buildMessage({ author: { id: 'u1', bot: false }, guildId: null });
    await plugin.events?.messageCreate?.(ctx, message as never);
    expect(relayReporterDm).toHaveBeenCalledExactlyOnceWith(expect.anything(), message);
    expect(relayAdminMessage).not.toHaveBeenCalled();
  });

  it('relays a hub message from a person to the reporter', async () => {
    const { plugin, ctx } = configured();
    const message = buildMessage({ author: { id: 'u1', bot: false }, guildId: HUB.guildId });
    await plugin.events?.messageCreate?.(ctx, message as never);
    expect(relayAdminMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), message);
    expect(relayReporterDm).not.toHaveBeenCalled();
  });

  it.each([
    ['a bot author', { author: { id: 'b', bot: true }, guildId: null }],
    ['another server', { author: { id: 'u1', bot: false }, guildId: '999' }],
  ])('relays nothing for %s', async (_name, fields) => {
    const { plugin, ctx } = configured();
    await plugin.events?.messageCreate?.(ctx, buildMessage(fields) as never);
    expect(relayReporterDm).not.toHaveBeenCalled();
    expect(relayAdminMessage).not.toHaveBeenCalled();
  });
});
