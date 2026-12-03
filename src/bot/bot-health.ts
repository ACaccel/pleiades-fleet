/**
 * The bot's liveness endpoint: a {@link HealthMonitor} fed by the Discord
 * client, served on `HEALTH_PORT` when set and on the notification relay and
 * earthquake alert APIs, which pass the monitor to their listeners.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Status, type Client } from 'discord.js';

import { closeServerBounded, HealthMonitor, listenHealth } from '../core/http';
import { logSystem, type Logger } from '../core/logger';

/** True once the client is ready and while every gateway shard is connected. */
export const gatewayConnected = (client: Client): boolean =>
  client.isReady() && client.ws.shards.every((shard) => shard.status === Status.Ready);

export class BotHealth {
  public readonly monitor: HealthMonitor;
  private server: Server | undefined;

  public constructor(client: Client) {
    this.monitor = new HealthMonitor({ gatewayConnected: () => gatewayConnected(client) });
  }

  /** Start sampling and, with a port, listen on loopback; a taken port rejects. */
  public async start(port: number | undefined, logger: Logger): Promise<void> {
    this.monitor.start();
    if (port === undefined) return;
    this.server = await listenHealth(this.monitor, port);
    const bound = (this.server.address() as AddressInfo).port;
    logSystem(logger, `health endpoint is listening on 127.0.0.1:${bound}/healthz`);
  }

  public async stop(): Promise<void> {
    this.monitor.stop();
    const server = this.server;
    this.server = undefined;
    if (server !== undefined) await closeServerBounded(server);
  }
}
