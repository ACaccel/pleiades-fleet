import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOKENS } from '../../../src/bot/tokens';
import { createContainer } from '../../../src/core/ioc';
import { createModerationVotePlugin } from '../../../src/plugins/moderation-vote';
import * as service from '../../../src/application/moderation-vote/service';
import { buildPluginContext, silentLogger } from '../../fixtures/runtime';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import { MemberPunishments } from '../../../src/application/moderation-vote/member-punishments';

const options = {
  botId: 'bot-1',
  settings: undefined,
  personaName: () => 'Persona',
  isAdmin: () => false,
  threadModerationEnabled: true,
};

const context = (logger = silentLogger(), cards = new CardRefreshCoalescer()) => {
  const container = createContainer();
  container.registerSingleton(TOKENS.DiscordClient, () => ({}) as never);
  container.registerSingleton(
    TOKENS.GuildRegistry,
    () => ({ getRepos: () => undefined, listGuildIds: () => ['g1'] }) as never,
  );
  container.registerSingleton(TOKENS.JobMap, () => new Map());
  container.registerSingleton(TOKENS.CardRefresher, () => cards);
  container.registerSingleton(TOKENS.MemberPunishments, () => new MemberPunishments());
  return buildPluginContext({ logger, resolve: container.resolve.bind(container) });
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('moderation-vote plugin', () => {
  it('reschedules every guild on ready and one guild after database recovery', async () => {
    const reboot = vi.spyOn(service, 'rebootModerationVotes').mockResolvedValue();
    const plugin = createModerationVotePlugin(options);
    await plugin.onReady?.(context());
    await plugin.onGuildDatabaseReady?.(context(), 'g2');
    expect(reboot).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ botId: 'bot-1', settings: undefined }),
      undefined,
    );
    expect(reboot).toHaveBeenNthCalledWith(2, expect.anything(), 'g2');
    expect(reboot.mock.calls[0]?.[0].personaName()).toBe('Persona');
  });

  it('logs instead of failing startup when recovery throws', async () => {
    vi.spyOn(service, 'rebootModerationVotes').mockRejectedValue(new Error('boom'));
    const logger = silentLogger();
    const error = vi.spyOn(logger, 'error');
    await expect(
      createModerationVotePlugin(options).onReady?.(context(logger)),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });

  it('drops pending vote-card redraws on shutdown and leaves other cards alone', async () => {
    const cards = new CardRefreshCoalescer();
    const cancelAll = vi.spyOn(cards, 'cancelAll');
    await createModerationVotePlugin(options).onShutdown?.(context(silentLogger(), cards));
    expect(cancelAll).toHaveBeenCalledTimes(1);
    expect(cancelAll).toHaveBeenCalledWith('vote-card:');
  });
});
