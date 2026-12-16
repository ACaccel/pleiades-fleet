/**
 * NotificationRelayPlugin — a loopback HTTP API through which any local
 * service posts a notification card to a configured Discord channel and
 * then keeps editing that one message. The API knows nothing about its
 * callers: a deployment, an alert and a report send the same contract.
 *
 * `PUT /notifications/:route/:key` posts the first update for a route and
 * caller key, and edits the same message afterwards; see `internal/` for
 * the request contract, rendering and delivery.
 *
 * Assembled only by `konata`. Without a port the plugin logs that it is
 * disabled and does nothing. `start` binds the server rather than
 * `onReady`, so a taken port or a missing database disables the plugin
 * during startup, where deployment readiness reports it; requests that
 * arrive before the Discord client is ready are answered with 503.
 * `onShutdown` closes the server within the shutdown budget.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { TOKENS } from '../../bot/tokens';
import { NOTIFY_API_KEY_MIN_LENGTH } from '../../core/config';
import { closeServerBounded, withHealthRoute, type HealthProbe } from '../../core/http';
import { asGuildId } from '../../core/ids';
import { logError, logSystem } from '../../core/logger';
import type { Plugin } from '../../core/plugin';
import {
  MongoNotificationThreadRepo,
  type NotificationThreadRepo,
} from '../../persistence/repositories/notification-thread.repo';
import {
  buildNotificationApp,
  countRelayDeliveries,
  createCallerCheck,
  createNotificationRelay,
  parseCallerKeys,
  parseNotificationRoutes,
} from './internal';

const PLUGIN_ID = 'notification-relay';

/** The API is for services on the same host only. */
const LISTEN_HOST = '127.0.0.1';

/** Configuration for {@link createNotificationRelayPlugin}. */
interface NotificationRelayPluginConfig {
  /** The relaying bot's application ID; scopes stored threads per bot. */
  readonly botId: string;
  /** Loopback port (`NOTIFY_API_PORT`); the API is disabled without it. */
  readonly port?: number | undefined;
  /** Shared bearer secret (`NOTIFY_API_KEY`), for the routes that name no callers. */
  readonly apiKey?: string | undefined;
  /** Per-caller bearer secrets (`NOTIFY_API_KEYS`), for the routes that list callers. */
  readonly callerKeys?: string | undefined;
  /** The bot's raw `notificationRoutes` block. */
  readonly routes?: unknown;
  /** Answers `GET /healthz` on the relay port; omitted, the port serves only the API. */
  readonly health?: HealthProbe | undefined;
}

/** Optional collaborators for tests. */
interface NotificationRelayPluginDeps {
  /** Replaces the MongoDB thread store of a route guild. */
  readonly store?: (guildId: string) => Promise<NotificationThreadRepo>;
}

/**
 * Build the notification relay plugin. Routes and keys are validated here,
 * so a malformed configuration, or a route no configured key can reach,
 * stops startup.
 */
export const createNotificationRelayPlugin = (
  config: NotificationRelayPluginConfig,
  deps: NotificationRelayPluginDeps = {},
): Plugin => {
  const routes = parseNotificationRoutes(config.routes);
  const { port, apiKey } = config;
  const callerKeys = parseCallerKeys(config.callerKeys, NOTIFY_API_KEY_MIN_LENGTH);
  if (apiKey !== undefined && apiKey.length < NOTIFY_API_KEY_MIN_LENGTH) {
    throw new Error(
      `notification relay needs an API key of at least ${NOTIFY_API_KEY_MIN_LENGTH} characters`,
    );
  }
  const identify = createCallerCheck(apiKey, callerKeys);
  if (port !== undefined) {
    if (apiKey === undefined && callerKeys.size === 0) {
      throw new Error('notification relay needs an API key: NOTIFY_API_KEY or NOTIFY_API_KEYS');
    }
    for (const [name, route] of routes) {
      if (route.callers === undefined && apiKey === undefined) {
        throw new Error(
          `notification route ${name} lists no callers and NOTIFY_API_KEY is not set`,
        );
      }
      const keyless = route.callers?.find((caller) => !callerKeys.has(caller));
      if (keyless !== undefined) {
        throw new Error(
          `notification route ${name} names caller ${keyless}, which has no key in NOTIFY_API_KEYS`,
        );
      }
    }
  }
  let server: Server | undefined;

  return {
    id: PLUGIN_ID,

    async start(ctx): Promise<void> {
      if (port === undefined) {
        logSystem(ctx.logger, 'NOTIFY_API_PORT is not set; notification relay API is disabled');
        return;
      }
      const store =
        deps.store ??
        (() => {
          const connections = ctx.resolve(TOKENS.ConnectionManager);
          return async (guildId: string): Promise<NotificationThreadRepo> =>
            new MongoNotificationThreadRepo(await connections.getConnection(asGuildId(guildId)));
        })();
      const relay = countRelayDeliveries(
        createNotificationRelay({
          client: ctx.resolve(TOKENS.DiscordClient),
          botId: config.botId,
          store,
          translator: ctx.translator,
          clock: ctx.clock,
          logger: ctx.logger,
        }),
        ctx.resolve(TOKENS.UsageRecorder),
      );
      const app = buildNotificationApp({
        routes,
        identify,
        relay,
        clock: ctx.clock,
        logger: ctx.logger,
      });

      await new Promise<void>((resolve, reject) => {
        const listener = config.health === undefined ? app : withHealthRoute(config.health, app);
        const listening = createServer(listener).listen(port, LISTEN_HOST, () => {
          // Report the bound port: it differs from the configured one when that is 0.
          const bound = (listening.address() as AddressInfo).port;
          logSystem(
            ctx.logger,
            `notification relay API is listening on ${LISTEN_HOST}:${bound} with ${routes.size} route(s)`,
          );
          // Startup is settled; later socket errors are runtime events to log.
          listening.removeListener('error', reject);
          listening.on('error', (err: Error) => logError(ctx.logger, null, err));
          resolve();
        });
        listening.on('error', reject);
        server = listening;
      });
    },

    async onShutdown(ctx): Promise<void> {
      if (server === undefined) return;
      const listening = server;
      server = undefined;
      await closeServerBounded(listening, () => {
        logSystem(
          ctx.logger,
          'notification relay API did not close within the shutdown budget; continuing',
        );
      });
      logSystem(ctx.logger, 'notification relay API closed');
    },
  };
};

/** The block schema, for the bot config registry (`src/bot/config-schema.ts`). */
export { NotificationRoutesSchema as notificationRoutesSchema } from './internal/config';
