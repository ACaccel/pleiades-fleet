import type { Client } from 'discord.js';
import { ActivityType, Events } from 'discord.js';

import { BaseBot } from '@bot';
import type { Env } from '../../core/config';
import type { BotConfig } from '../config-schema';
import { TOKENS } from '../tokens';
import { createGuildSettings } from '../guild-settings';
import { commandsForBot } from '../default-commands';
import {
  createAutoReplyPlugin,
  createActivityPlugin,
  createBugReportPlugin,
  createEarthquakePlugin,
  createGiveawayPlugin,
  createModerationVotePlugin,
  createAnnouncementPlugin,
  createGuildEventsPlugin,
  createSocialFeedPlugin,
  createSocialLinkPreviewPlugin,
  createTempRolePlugin,
} from '@plugins';
import {
  createDefaultFeedPlatformRegistry,
  parseFeedPlatformsConfig,
} from '../../infra/social-feed';

/** `tomori`'s `config.json`, validated against its schema at startup. */
type TomoriConfig = BotConfig<'tomori'>;

interface EarthquakeSettings {
  readonly alertPort?: number | undefined;
  readonly alertKey?: string | undefined;
  readonly cwaApiKey?: string | undefined;
}

export class Tomori extends BaseBot<TomoriConfig> {
  public constructor(
    client: Client,
    env: Env,
    config: TomoriConfig,
    earthquake: EarthquakeSettings = {},
  ) {
    super(client, env, {
      ...config,
      commands: commandsForBot('tomori', config.commands),
    });
    this.container.registerSingleton(TOKENS.GuildSettings, () =>
      createGuildSettings(this, config, {
        earthquake: {
          alerts: earthquake.alertPort !== undefined,
          reports: earthquake.cwaApiKey !== undefined,
        },
      }),
    );
    // Intro paragraph rendered at the top of the `/help` embed; the
    // key is resolved once the translator is loaded (see BaseBot.run).
    this.helpMessageKey = 'replies:tomori.help_message';
    this.personaSection = 'replies:tomori';
    // Tomori opts into auto-reply, guild-event mirroring, social-link
    // preview, giveaway, activity and temporary-role behaviour
    // by registering the corresponding plugins explicitly. Plugins
    // resolve their dependencies through `ctx`, so the composition root
    // does not deep-import `plugins/*/internal`.
    //
    // `guild-events` is what subscribes to `messageUpdate` /
    // `messageDelete` / `guildMemberUpdate` / `guildCreate`; without
    // it the ClientEventBridge never wires those Discord events for
    // auditing and no audit log / channel mirror is produced.
    // (`social-link-preview` also listens to edits and deletions, only to
    // re-suppress late auto-embeds and withdraw its own previews.)
    this.use(createAutoReplyPlugin(this.config.auto_reply, this.guildSettings));
    this.use(createGuildEventsPlugin(this.config.guild_events, { settings: this.guildSettings }));
    // Social-link preview: detect share links, post a richer preview,
    // and suppress the user's original auto-embed (mirrors nijika).
    this.use(
      createSocialLinkPreviewPlugin(this.config.social_link_preview, {
        settings: this.guildSettings,
      }),
    );
    this.use(createGiveawayPlugin());
    // Persisted `/ban_user` and thread votes are rescheduled after restarts.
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
    // Temporary, permission-less notification roles with a self-claim
    // button and a hard 30-day expiry (see `createTempRolePlugin`).
    this.use(createTempRolePlugin());
    // `/bug_report` tickets: relay between the hub forum and reporters' DMs.
    this.use(
      createBugReportPlugin({
        config: this.config.bug_report,
        isAdmin: (userId) => this.isAdmin(userId),
        label: () => this.personaName || (this.client.user?.username ?? this.clientId),
      }),
    );
    const platforms = createDefaultFeedPlatformRegistry(
      parseFeedPlatformsConfig(this.config.social_feed),
    );
    this.container.registerSingleton(TOKENS.FeedPlatformRegistry, () => platforms);
    this.use(createSocialFeedPlugin(this.config.social_feed, { platforms }));
    this.use(
      createEarthquakePlugin(
        { ...earthquake, alertConfig: this.config.earthquake_alert, health: this.health.monitor },
        { settings: this.guildSettings },
      ),
    );
    this.registerPresence();
    this.client.on(Events.GuildDelete, (guild) => this.invalidateGuildRuntime(guild.id));
  }

  protected override supportsGuildSettings(): boolean {
    return true;
  }

  /**
   * Without an explicit presence, Discord clients tend to render an idle
   * bot as offline even though its gateway session is still alive.
   * Register a ready-time presence so tomori reliably appears online.
   * A Playing activity renders as the profile card's "Playing" panel.
   */
  private registerPresence(): void {
    this.client.once(Events.ClientReady, () => {
      const text = this.translator?.t('replies:tomori.presence_text') ?? '';
      if (text.length === 0) return;
      this.client.user?.setPresence({
        status: 'online',
        activities: [
          {
            name: text,
            type: ActivityType.Playing,
          },
        ],
      });
    });
  }
}
