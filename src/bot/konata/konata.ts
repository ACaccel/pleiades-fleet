import type { Client } from 'discord.js';
import { ActivityType, Events } from 'discord.js';

import { BaseBot } from '@bot';
import { fileLogsEnabled, readLogDirectory, type Env } from '../../core/config';
import type { BotConfig, BotName } from '../config-schema';
import type { ClientEventBridgeSuppression } from '../client-event-bridge';
import {
  createLlmChatPlugin,
  createReplyWithdrawalPlugin,
  createNotificationRelayPlugin,
  createOpsDigestPlugin,
} from '@plugins';
import { parseAiPolicy, requireProviderKeys } from '../../application/ai/policy';
import { parseUsageConfig } from '../../application/usage';

/** `konata`'s `config.json`, validated against its schema at startup. */
type KonataConfig = BotConfig<'konata'>;

/** `NOTIFY_API_PORT`, `NOTIFY_API_KEY` and `NOTIFY_API_KEYS` from the validated env. */
interface NotifyApiSettings {
  readonly port?: number | undefined;
  readonly apiKey?: string | undefined;
  readonly callerKeys?: string | undefined;
}

/**
 * Konata composition root. The entire LLM chat lifecycle (session
 * management, provider dispatch, chunked reply, pre-warm) lives in
 * {@link createLlmChatPlugin}; this class registers that plugin, the
 * loopback notification relay API ({@link createNotificationRelayPlugin},
 * off without a port), the operator digest ({@link createOpsDigestPlugin},
 * with an `ops_digest` block) and a Discord presence.
 *
 * Listener policy: Konata is a pure LLM-chat bot. It opts out of the
 * guildCreate raw listener through the `eventBridgeSuppression` hook so
 * the bridge does not install it.
 */
export class Konata extends BaseBot<KonataConfig> {
  public constructor(
    client: Client,
    env: Env,
    config: KonataConfig,
    notifyApi: NotifyApiSettings = {},
  ) {
    super(client, env, config);
    this.helpFeatures = ['llm_chat'];
    // Registered before the feature whose replies it withdraws.
    const replyWithdrawal = createReplyWithdrawalPlugin({ botId: this.clientId });
    this.use(replyWithdrawal.plugin);
    this.use(
      createLlmChatPlugin({
        clientId: this.clientId,
        // Parsed here so a malformed `ai` block, or one naming a provider
        // without its API key, stops startup.
        policy: requireProviderKeys(parseAiPolicy(config), {
          xai: env.XAI_API_KEY,
          openai: env.OPENAI_API_KEY,
          anthropic: env.ANTHROPIC_API_KEY,
          gemini: env.GEMINI_API_KEY,
        }),
        isAdmin: (userId) => this.isAdmin(userId),
        replies: replyWithdrawal.recorder,
      }),
    );
    this.use(
      createNotificationRelayPlugin({
        botId: this.clientId,
        port: notifyApi.port,
        apiKey: notifyApi.apiKey,
        callerKeys: notifyApi.callerKeys,
        routes: config.notificationRoutes,
        health: this.health.monitor,
      }),
    );
    if (config.ops_digest !== undefined) {
      const usage = parseUsageConfig(config.usage);
      this.use(
        createOpsDigestPlugin({
          config: config.ops_digest,
          botId: this.clientId,
          hubGuildId: usage.hubGuildId,
          usageTimeZone: usage.timeZone,
          logRoot: fileLogsEnabled() ? readLogDirectory() : undefined,
        }),
      );
    }
    this.registerPresence();
  }

  protected override recordsUsage(): boolean {
    return true;
  }

  protected override personalityKey(): BotName {
    return 'konata';
  }

  protected override eventBridgeSuppression(): ClientEventBridgeSuppression {
    return { guildCreate: true };
  }

  /**
   * Without an explicit presence, Discord clients tend to render an idle bot
   * as offline even though its gateway session is still alive. Register a
   * ready-time presence so konata reliably appears online with a custom
   * status line.
   */
  private registerPresence(): void {
    this.client.once(Events.ClientReady, () => {
      const text = this.t('replies:konata.presence_text');
      if (text.length === 0) return;
      this.client.user?.setPresence({
        status: 'online',
        activities: [
          {
            name: text,
            type: ActivityType.Custom,
            state: text,
          },
        ],
      });
    });
  }
}
