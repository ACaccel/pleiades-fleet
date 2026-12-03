import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKENS } from '../../../src/bot/tokens';
import { createContainer } from '../../../src/core/ioc';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import { createAnnouncementPlugin } from '../../../src/plugins/announcement';
import * as service from '../../../src/application/announcement/service';
import { buildPluginContext, silentLogger } from '../../fixtures/runtime';

const options = { botId: 'bot-1', settings: undefined, isAdmin: (id: string) => id === 'admin' };

const context = (logger = silentLogger()) => {
  const container = createContainer();
  container.registerSingleton(TOKENS.DiscordClient, () => ({}) as never);
  container.registerSingleton(
    TOKENS.GuildRegistry,
    () => ({ getRepos: () => undefined, listGuildIds: () => ['g1'] }) as never,
  );
  container.registerSingleton(TOKENS.JobMap, () => new Map());
  container.registerSingleton(TOKENS.CardRefresher, () => new CardRefreshCoalescer());
  return buildPluginContext({ logger, resolve: container.resolve.bind(container) });
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('announcement plugin', () => {
  it('reschedules every guild on ready and one guild after database recovery', async () => {
    const reboot = vi.spyOn(service, 'rebootAnnouncements').mockResolvedValue();
    const plugin = createAnnouncementPlugin(options);
    await plugin.onReady?.(context());
    await plugin.onGuildDatabaseReady?.(context(), 'g2');
    expect(reboot).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ botId: 'bot-1', settings: undefined }),
      undefined,
    );
    expect(reboot).toHaveBeenNthCalledWith(2, expect.anything(), 'g2');
    expect(reboot.mock.calls[0]?.[0].isAdmin('admin')).toBe(true);
  });

  it('logs instead of failing startup when recovery throws', async () => {
    vi.spyOn(service, 'rebootAnnouncements').mockRejectedValue(new Error('boom'));
    const logger = silentLogger();
    const error = vi.spyOn(logger, 'error');
    await expect(
      createAnnouncementPlugin(options).onReady?.(context(logger)),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
