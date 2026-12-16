import type { Client } from 'discord.js';
import { ActivityType, Events } from 'discord.js';

import { BaseBot } from '@bot';
import type { Env } from '../core/config';
import type { BotConfig, BotName } from './config-schema';
import { TOKENS } from './tokens';
import { createGuildSettings } from './guild-settings';
import { commandsForBot } from './default-commands';
import {
  createAutoReplyPlugin,
  createActivityPlugin,
  createAnnouncementPlugin,
  createBugReportPlugin,
  createEarthquakePlugin,
  createGiveawayPlugin,
  createGuildEventsPlugin,
  createModerationVotePlugin,
  createProfileRotationPlugin,
  createSocialFeedPlugin,
  createSocialLinkPreviewPlugin,
  createReplyWithdrawalPlugin,
  createTempRolePlugin,
} from '@plugins';
import { createDefaultFeedPlatformRegistry, parseFeedPlatformsConfig } from '../infra/social-feed';

/** The personalities built from the shared community composition. */
type CommunityBotName = 'nijika' | 'tomori';

/** A community personality's validated `config.json`. */
export type CommunityBotConfig = BotConfig<'nijika'> | BotConfig<'tomori'>;

/** The earthquake plugin's settings from the validated env. */
export interface EarthquakeSettings {
  /** `EARTHQUAKE_ALERT_PORT`; the early-warning API is off without it. */
  readonly alertPort?: number | undefined;
  /** `EARTHQUAKE_ALERT_KEY`; required with a port. */
  readonly alertKey?: string | undefined;
  /** `CWA_API_KEY`; report polling is off without it. */
  readonly cwaApiKey?: string | undefined;
}

/** What a community personality changes about the shared composition. */
export interface CommunityBotOptions {
  /** Names the persona strings (`replies:<name>`) and the default commands. */
  readonly name: CommunityBotName;
  /**
   * Early-warning port and key plus the CWA open-data key, sourced from the
   * validated env in the bot's `index.ts` so the composition root stays the
   * single place that touches the environment.
   */
  readonly earthquake: EarthquakeSettings;
}

/**
 * The community personalities (Tomori and Nijika): `/settings`, automatic
 * replies, event mirroring, social previews and feeds, giveaways, votes,
 * announcements, activities, temporary roles, bug reports and earthquake
 * delivery, all governed by each server's settings. A subclass passes only
 * what differs and may register further plugins after `super`.
 */
export abstract class CommunityBot<TConfig extends CommunityBotConfig> extends BaseBot<TConfig> {
  private readonly communityName: CommunityBotName;

  protected constructor(client: Client, env: Env, config: TConfig, options: CommunityBotOptions) {
    super(client, env, { ...config, commands: commandsForBot(options.name, config.commands) });
    this.communityName = options.name;
    this.composeCommunityBot(config, options);
  }

  protected override supportsGuildSettings(): boolean {
    return true;
  }

  protected override recordsUsage(): boolean {
    return true;
  }

  protected override personalityKey(): BotName {
    return this.communityName;
  }

  /**
   * Register the shared services and plugins. Plugins resolve their
   * dependencies through `ctx`, so the composition root does not
   * deep-import `plugins/*\/internal`.
   */
  private composeCommunityBot(config: TConfig, options: CommunityBotOptions): void {
    const { earthquake } = options;
    this.container.registerSingleton(TOKENS.GuildSettings, () =>
      createGuildSettings(this, config, {
        earthquake: {
          alerts: earthquake.alertPort !== undefined,
          reports: earthquake.cwaApiKey !== undefined,
        },
        profileRotation: true,
      }),
    );
    // Resolved from this section inside BaseBot.run() once the translator is loaded.
    this.personaSection = `replies:${options.name}`;
    this.helpFeatures = ['social_preview', 'gallery_reader', 'auto_reply', 'earthquake'];

    this.use(createAutoReplyPlugin(this.config.auto_reply, this.guildSettings));
    // `guild-events` subscribes to `messageUpdate` / `messageDelete` /
    // `guildMemberUpdate` / `guildCreate`; without it the ClientEventBridge
    // never wires those events and no audit log or channel mirror is produced.
    this.use(
      createGuildEventsPlugin(this.config.guild_events, {
        botId: this.clientId,
        settings: this.guildSettings,
      }),
    );
    // Registered before the features whose replies it withdraws.
    const replyWithdrawal = createReplyWithdrawalPlugin({ botId: this.clientId });
    this.use(replyWithdrawal.plugin);
    // Detect share links, post a richer preview and suppress the original auto-embed.
    this.use(
      createSocialLinkPreviewPlugin(this.config.social_link_preview, {
        settings: this.guildSettings,
        replies: replyWithdrawal.recorder,
      }),
    );
    this.use(createGiveawayPlugin());
    // Persisted `/vote timeout` and thread votes are rescheduled after restarts.
    this.use(
      createModerationVotePlugin({
        botId: this.clientId,
        settings: this.guildSettings,
        personaName: () => this.personaName,
        isAdmin: (userId) => this.isAdmin(userId),
        threadModerationEnabled: this.threadModerationEnabled,
      }),
    );
    // Scheduled `/announce` posts are rescheduled after restarts.
    this.use(
      createAnnouncementPlugin({
        botId: this.clientId,
        settings: this.guildSettings,
        isAdmin: (userId) => this.isAdmin(userId),
      }),
    );
    this.use(createActivityPlugin());
    // Permission-less notification roles with a self-claim button and a 30-day expiry.
    this.use(createTempRolePlugin());
    // `/bug_report` tickets: relay between the hub forum and reporters' DMs.
    this.use(
      createBugReportPlugin({
        config: this.config.bug_report,
        isAdmin: (userId) => this.isAdmin(userId),
        label: () => this.personaName || (this.client.user?.username ?? this.clientId),
      }),
    );
    // Feed platforms are built once and shared: the poller reads timelines
    // through the registry and the `/feed` commands validate accounts with it.
    const platforms = createDefaultFeedPlatformRegistry(
      parseFeedPlatformsConfig(this.config.social_feed),
    );
    this.container.registerSingleton(TOKENS.FeedPlatformRegistry, () => platforms);
    this.use(createSocialFeedPlugin(this.config.social_feed, { platforms }));
    // Early-warning API (its `start` hook owns the loopback server) plus the
    // CWA report poller; each runs only when configured, and each server opts
    // in through `/settings`.
    this.use(
      createEarthquakePlugin(
        { ...earthquake, alertConfig: this.config.earthquake_alert, health: this.health.monitor },
        { settings: this.guildSettings },
      ),
    );
    // Server name and icon rotation, restored when it ends; state survives restarts.
    this.use(
      createProfileRotationPlugin({
        settings: this.guildSettings,
        timeZone: (guildId) => this.withGuildContext(guildId, () => this.timeZone),
      }),
    );
    this.registerPresence(options.name);
    this.client.on(Events.GuildDelete, (guild) => this.invalidateGuildRuntime(guild.id));
  }

  /**
   * Without an explicit presence, Discord clients tend to render an idle
   * bot as offline even though its gateway session is still alive. A
   * Playing activity renders as the profile card's "Playing" panel.
   */
  private registerPresence(name: CommunityBotName): void {
    this.client.once(Events.ClientReady, () => {
      const text = this.t(`replies:${name}.presence_text`);
      if (text.length === 0) return;
      this.client.user?.setPresence({
        status: 'online',
        activities: [{ name: text, type: ActivityType.Playing }],
      });
    });
  }
}
