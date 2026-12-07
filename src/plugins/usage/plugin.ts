/**
 * UsagePlugin — the bot-side half of usage recording.
 *
 * - Counts every human guild message (`guild:messages` and the author's
 *   `messages`); bots, webhooks and system messages are skipped.
 * - Starts the recorder's one-minute flush and flushes what is left on
 *   shutdown. The composition root registers this plugin first, so its
 *   `onShutdown` runs after every other plugin stopped recording.
 * - With `usage.hubGuildId`, keeps this bot's entry in the bot presence
 *   registry current: on ready, when the bot joins or leaves a guild, and
 *   daily.
 *
 * The recorder itself is built and bound (`TOKENS.UsageRecorder`) by
 * `BaseBot`, so features record through it whether or not this plugin
 * started. Subscribing to `guildCreate` takes that event from the event
 * bridge's onboarding fallback; the bots that register this plugin onboard
 * through `guild-events` or opt out of the fallback.
 */
import type { Client } from 'discord.js';

import { TOKENS } from '../../bot/tokens';
import { asGuildId } from '../../core/ids';
import type { Plugin, PluginEventSubscriptions } from '../../core/plugin';
import { BotPresencePublisher, type BufferedUsageRecorder } from '../../application/usage';
import { MongoBotPresenceRepo } from '../../persistence/repositories';

const PLUGIN_ID = 'usage';

/** How long shutdown waits for the final flush. */
const SHUTDOWN_FLUSH_MS = 5_000;

interface UsagePluginOptions {
  /** `undefined` when the bot does not record usage. */
  readonly recorder: BufferedUsageRecorder | undefined;
  /** The bot presence registry entry to maintain; `undefined` without a hub guild. */
  readonly presence:
    | {
        readonly hubGuildId: string;
        readonly botId: string;
        /**
         * The personality key, read when the plugin initializes because a
         * composition root may learn it only after `BaseBot`'s constructor.
         */
        readonly botKey: () => string | undefined;
        readonly usageEnabled: boolean;
        readonly logDirAvailable: boolean;
      }
    | undefined;
}

const snapshotOf = (client: Client) => () =>
  client.isReady()
    ? {
        name: client.user.username,
        guilds: [...client.guilds.cache.values()].map((guild) => ({
          id: guild.id,
          name: guild.name,
        })),
      }
    : undefined;

export const createUsagePlugin = (options: UsagePluginOptions): Plugin => {
  const { recorder, presence } = options;
  let publisher: BotPresencePublisher | undefined;
  const republish = (): void => {
    void publisher?.publish();
  };

  const events: PluginEventSubscriptions = {
    ...(recorder === undefined
      ? {}
      : {
          messageCreate: (_ctx, message): void => {
            if (message.guildId === null || message.author.bot) return;
            if (message.webhookId !== null || message.system) return;
            recorder.recordMessage(message.guildId, message.author.id);
          },
        }),
    ...(presence === undefined ? {} : { guildCreate: republish, guildDelete: republish }),
  };

  return {
    id: PLUGIN_ID,

    async init(ctx): Promise<void> {
      if (presence === undefined) return;
      const connections = ctx.resolve(TOKENS.ConnectionManager);
      publisher = new BotPresencePublisher({
        botId: presence.botId,
        botKey: presence.botKey(),
        usageEnabled: presence.usageEnabled,
        logDirAvailable: presence.logDirAvailable,
        store: async () =>
          new MongoBotPresenceRepo(await connections.getConnection(asGuildId(presence.hubGuildId))),
        snapshot: snapshotOf(ctx.resolve(TOKENS.DiscordClient)),
        clock: ctx.clock,
        logger: ctx.logger,
      });
    },

    async start(): Promise<void> {
      recorder?.start();
    },

    async onReady(): Promise<void> {
      if (publisher === undefined) return;
      // Not awaited: a slow hub database must not hold up other plugins' readiness.
      void publisher.publish();
      publisher.start();
    },

    async onShutdown(): Promise<void> {
      publisher?.stop();
      await recorder?.stop(SHUTDOWN_FLUSH_MS);
    },

    events,
  };
};
