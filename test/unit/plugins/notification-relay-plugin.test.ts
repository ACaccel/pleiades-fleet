/**
 * Notification relay plugin lifecycle: configuration fails fast, the API
 * stays off without a port, and shutdown tolerates a server never started.
 */
import { describe, expect, it } from 'vitest';

import { createNotificationRelayPlugin } from '../../../src/plugins/notification-relay';
import { buildPluginContext, spyLogger } from '../../fixtures/runtime';

const KEY = 'k'.repeat(32);

describe('notification relay plugin', () => {
  it('rejects a port without a long enough key', () => {
    expect(() => createNotificationRelayPlugin({ botId: 'konata', port: 8787 })).toThrow(
      /NOTIFY_API_KEY or NOTIFY_API_KEYS/,
    );
    expect(() =>
      createNotificationRelayPlugin({ botId: 'konata', port: 8787, apiKey: 'short' }),
    ).toThrow(/at least 32 characters/);
  });

  it('rejects a route that no configured key can reach', () => {
    const route = { guildId: '123456789012345678', channelId: '223456789012345678' };
    const build = (callerKeys: string, routes: unknown, apiKey?: string) => () =>
      createNotificationRelayPlugin({ botId: 'konata', port: 8787, apiKey, callerKeys, routes });

    expect(build(`lcm=${KEY}`, { deploy: route })).toThrow(/lists no callers/);
    expect(build(`lcm=${KEY}`, { deploy: { ...route, callers: ['desk'] } })).toThrow(
      /names caller desk, which has no key/,
    );
    expect(build(`lcm=${KEY}`, { deploy: { ...route, callers: ['lcm'] } })).not.toThrow();
    expect(build(`lcm=${KEY}`, { deploy: route }, 's'.repeat(32))).not.toThrow();
  });

  it('rejects malformed caller keys without repeating them', () => {
    const build = (callerKeys: string) => () =>
      createNotificationRelayPlugin({ botId: 'konata', port: 8787, callerKeys });

    expect(build('lcm')).toThrow(/name=key pairs/);
    expect(build(`LCM=${KEY}`)).toThrow(/name=key pairs/);
    expect(build('lcm=secret-but-short')).toThrow(/^NOTIFY_API_KEYS: the key of caller lcm needs/);
    expect(build(`lcm=${KEY},lcm=${'j'.repeat(32)}`)).toThrow(/twice/);
    expect(build(`lcm=${KEY},desk=${KEY}`)).toThrow(/must differ/);
  });

  it('rejects malformed routes at composition', () => {
    expect(() =>
      createNotificationRelayPlugin({
        botId: 'konata',
        port: 8787,
        apiKey: KEY,
        routes: { deploy: { guildId: 'YOUR_GUILD_ID', channelId: 'x' } },
      }),
    ).toThrow();
  });

  it('logs that it is disabled without a port and binds nothing', async () => {
    const logger = spyLogger();
    const ctx = buildPluginContext({ logger });
    const plugin = createNotificationRelayPlugin({ botId: 'konata', apiKey: KEY });

    await plugin.start?.(ctx);

    expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/NOTIFY_API_PORT is not set/));
    await expect(plugin.onShutdown?.(ctx)).resolves.toBeUndefined();
  });

  it('fails startup without a database when no store is injected', async () => {
    const ctx = buildPluginContext();
    const plugin = createNotificationRelayPlugin({ botId: 'konata', port: 0, apiKey: KEY });

    await expect(plugin.start?.(ctx)).rejects.toThrow(/ConnectionManager/);
    await expect(plugin.onShutdown?.(ctx)).resolves.toBeUndefined();
  });
});
