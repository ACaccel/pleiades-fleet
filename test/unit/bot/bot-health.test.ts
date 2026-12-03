import { Status, type Client } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { BotHealth, gatewayConnected } from '../../../src/bot/bot-health';
import type { Logger } from '../../../src/core/logger';

const client = (ready: boolean, shards: Status[]) =>
  ({
    isReady: () => ready,
    ws: {
      shards: {
        every: (test: (shard: { status: Status }) => boolean) =>
          shards.every((status) => test({ status })),
      },
    },
  }) as unknown as Client;

describe('bot health', () => {
  it('counts the gateway as connected only while ready with every shard ready', () => {
    expect(gatewayConnected(client(true, [Status.Ready, Status.Ready]))).toBe(true);
    expect(gatewayConnected(client(true, [Status.Ready, Status.Reconnecting]))).toBe(false);
    expect(gatewayConnected(client(false, [Status.Ready]))).toBe(false);
  });

  it('listens on the health port until stopped', async () => {
    const info = vi.fn();
    const health = new BotHealth(client(true, [Status.Ready]));
    const logger = { info } as unknown as Logger;
    await health.start(0, logger);
    const line = String(info.mock.calls.at(-1)?.at(-1));
    const port = /listening on 127\.0\.0\.1:(\d+)\/healthz/.exec(line)?.[1];
    const url = `http://127.0.0.1:${port}/healthz`;
    expect((await fetch(url)).status).toBe(503);
    health.monitor.markReady();
    expect((await fetch(url)).status).toBe(200);
    await health.stop();
    await expect(fetch(url)).rejects.toThrow();
  });

  it('only samples the event loop without a port', async () => {
    const health = new BotHealth(client(true, [Status.Ready]));
    await health.start(undefined, { info: vi.fn() } as unknown as Logger);
    health.monitor.markReady();
    expect(health.monitor.report().healthy).toBe(true);
    await health.stop();
  });
});
