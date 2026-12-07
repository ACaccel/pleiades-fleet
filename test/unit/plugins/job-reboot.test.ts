import { describe, expect, it, vi } from 'vitest';
import { TOKENS } from '../../../src/bot/tokens';
import { createContainer } from '../../../src/core/ioc';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import { createJobRebootPlugin, scheduledDeps } from '../../../src/plugins/job-reboot';
import { buildPluginContext, spyLogger } from '../../fixtures/runtime';

const context = () => {
  const logger = spyLogger();
  const cards = new CardRefreshCoalescer();
  const container = createContainer();
  container.registerSingleton(TOKENS.DiscordClient, () => ({}) as never);
  container.registerSingleton(TOKENS.GuildRegistry, () => ({}) as never);
  container.registerSingleton(TOKENS.JobMap, () => new Map());
  container.registerSingleton(TOKENS.CardRefresher, () => cards);
  const ctx = buildPluginContext({ logger, resolve: container.resolve.bind(container) });
  return { ctx, logger, cards };
};

describe('createJobRebootPlugin', () => {
  it('reboots every guild when ready and one guild after its database recovers', async () => {
    const reboot = vi.fn(async () => undefined);
    const plugin = createJobRebootPlugin({ id: 'sample', reboot, missing: 'jobs may be missing' });
    const { ctx } = context();

    await plugin.onReady?.(ctx);
    await plugin.onGuildDatabaseReady?.(ctx, 'g1');

    expect(plugin.id).toBe('sample');
    expect(reboot.mock.calls).toEqual([
      [ctx, undefined],
      [ctx, 'g1'],
    ]);
  });

  it('logs a failed reboot instead of failing the hook', async () => {
    const plugin = createJobRebootPlugin({
      id: 'sample',
      reboot: async () => {
        throw new Error('database offline');
      },
      missing: 'jobs may be missing',
    });
    const { ctx, logger } = context();

    await expect(plugin.onReady?.(ctx)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      { component: 'sample', err: expect.objectContaining({ message: 'database offline' }) },
      'sample: reboot failed; jobs may be missing',
    );
  });

  it('drops pending redraws of every card prefix on shutdown, and has no hook without one', async () => {
    const { ctx, cards } = context();
    const cancelAll = vi.spyOn(cards, 'cancelAll');
    const plugin = createJobRebootPlugin({
      id: 'sample',
      reboot: async () => undefined,
      missing: 'jobs may be missing',
      cardPrefixes: ['a:', 'b:'],
    });

    await plugin.onShutdown?.(ctx);

    expect(cancelAll.mock.calls).toEqual([['a:'], ['b:']]);
    const bare = createJobRebootPlugin({ id: 'bare', reboot: async () => undefined, missing: '' });
    expect(bare.onShutdown).toBeUndefined();
  });

  it('resolves the scheduled-item dependencies from the context', () => {
    const { ctx, cards } = context();
    const deps = scheduledDeps(ctx);
    expect(deps.cardRefresher).toBe(cards);
    expect(deps.logger).toBe(ctx.logger);
    expect(deps.clock).toBe(ctx.clock);
  });
});
