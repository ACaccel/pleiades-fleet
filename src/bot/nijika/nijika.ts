import type { Client } from 'discord.js';
import { ActivityType, Events } from 'discord.js';
import type { Config } from '@bot';
import { BaseBot } from '@bot';
import {
  createAutoReplyPlugin,
  createActivityPlugin,
  createBugReportPlugin,
  createDbInspectPlugin,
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
import { TOKENS } from '../tokens';
import { createGuildSettings } from '../guild-settings';
import { commandsForBot } from '../default-commands';

interface NijikaConfig extends Config {
  /** Operator-only resource ceilings for the per-guild panel. */
  guild_settings?: unknown;
  level_roles: Record<string, string>;
  /**
   * Raw `auto_reply` block. Parsed and defaulted by the plugin
   * (see `createAutoReplyPlugin`), so it is intentionally `unknown`
   * here and may be omitted entirely.
   */
  auto_reply?: unknown;
  /**
   * Raw `social_link_preview` block. Parsed and defaulted by the plugin
   * (see `createSocialLinkPreviewPlugin`), so it is intentionally
   * `unknown` here and may be omitted entirely.
   */
  social_link_preview?: unknown;
  /**
   * Raw `social_feed` block. Parsed and defaulted by the plugin
   * (see `createSocialFeedPlugin`), so it is intentionally `unknown`
   * here and may be omitted entirely. Its `platforms` sub-block is also
   * read here to build the shared platform registry.
   */
  social_feed?: unknown;
  /**
   * Raw `guild_events` block. Parsed and defaulted by the plugin
   * (see `createGuildEventsPlugin`), so it is intentionally `unknown`
   * here and may be omitted entirely.
   */
  guild_events?: unknown;
  /** Raw `bug_report` block; validated by `/bug_report` and its plugin. */
  bug_report?: unknown;
  /**
   * Raw `earthquake_alert` block. Parsed and defaulted by the earthquake
   * plugin (see `createEarthquakePlugin`), so it may be omitted entirely.
   */
  earthquake_alert?: unknown;
}

/** The earthquake plugin's settings from the validated env. */
interface EarthquakeSettings {
  /** `EARTHQUAKE_ALERT_PORT`; the early-warning API is off without it. */
  readonly alertPort?: number | undefined;
  /** `EARTHQUAKE_ALERT_KEY`; required with a port. */
  readonly alertKey?: string | undefined;
  /** `CWA_API_KEY`; report polling is off without it. */
  readonly cwaApiKey?: string | undefined;
}

export class Nijika extends BaseBot<NijikaConfig> {
  /**
   * @param earthquake - Early-warning API port and key plus the CWA
   *   open-data key, sourced from the validated env in `index.ts` and
   *   passed through the constructor (rather than read from `process.env`
   *   here) so the composition root stays the single place that touches
   *   the environment.
   * @param mongoInspectUri - Read-only account for `/db`
   *   (`Env.MONGO_INSPECT_URI`); required when `config.commands` lists `db`.
   */
  public constructor(
    client: Client,
    token: string,
    mongoURI: string,
    clientId: string,
    config: NijikaConfig,
    earthquake: EarthquakeSettings,
    mongoInspectUri: string | undefined,
  ) {
    super(client, token, mongoURI, clientId, {
      ...config,
      commands: commandsForBot('nijika', config.commands),
    });
    this.container.registerSingleton(TOKENS.GuildSettings, () => createGuildSettings(this, config));
    // `helpMessage` is resolved from this key inside BaseBot.run()
    // once the translator is loaded.
    this.helpMessageKey = 'replies:nijika.help_message';
    this.personaSection = 'replies:nijika';

    // Plugin registration. Channel suppression (which channels each
    // feature acts on) is resolved from the per-guild `permission_rank`
    // config via `TOKENS.PermissionRankPolicy`; the composition root no
    // longer threads a channel list in. Plugins resolve their
    // dependencies through `ctx`, so the composition root does not
    // deep-import `plugins/*/internal`.
    this.use(createAutoReplyPlugin(this.config.auto_reply, this.guildSettings));
    this.use(createGuildEventsPlugin(this.config.guild_events, { settings: this.guildSettings }));
    // Social-link preview: detect share links, post a richer preview,
    // and suppress the user's original auto-embed.
    this.use(
      createSocialLinkPreviewPlugin(this.config.social_link_preview, {
        settings: this.guildSettings,
      }),
    );
    this.use(createGiveawayPlugin());
    // Persisted `/ban_user` and thread votes are rescheduled after restarts.
    this.use(
      createModerationVotePlugin({
        botId: clientId,
        settings: this.guildSettings,
        personaName: () => this.personaName,
        isAdmin: (userId) => this.isAdmin(userId),
        threadModerationEnabled: this.threadModerationEnabled,
      }),
    );
    // Scheduled `/announce` posts are rescheduled after restarts.
    this.use(
      createAnnouncementPlugin({
        botId: clientId,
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
    // Feed platforms are built once from config and shared: the poller
    // reads timelines through the registry and the `/feed` commands
    // validate an account against the same instances.
    const feedPlatforms = createDefaultFeedPlatformRegistry(
      parseFeedPlatformsConfig(this.config.social_feed),
    );
    this.container.registerSingleton(TOKENS.FeedPlatformRegistry, () => feedPlatforms);
    // Polls each guild's stored feed subscriptions and forwards the new
    // posts that match every subscription's own filter.
    this.use(createSocialFeedPlugin(this.config.social_feed, { platforms: feedPlatforms }));
    // Earthquake early-warning API (its `start` hook owns the loopback
    // server) plus the CWA report poller; each runs only when configured.
    this.use(
      createEarthquakePlugin({
        alertPort: earthquake.alertPort,
        alertKey: earthquake.alertKey,
        cwaApiKey: earthquake.cwaApiKey,
        alertConfig: this.config.earthquake_alert,
      }),
    );
    if ((this.config.commands ?? []).includes('db')) {
      if (mongoInspectUri === undefined) {
        throw new Error('config.commands lists db, which requires MONGO_INSPECT_URI');
      }
      // Read-only `/db` inspection on its own verified read-only account.
      this.use(createDbInspectPlugin({ uri: mongoInspectUri }));
    }
    this.registerPresence();
    this.client.on(Events.GuildDelete, (guild) => this.invalidateGuildRuntime(guild.id));
  }

  /**
   * Without an explicit presence, Discord clients tend to render an idle
   * bot as offline even though its gateway session is still alive.
   * Register a ready-time presence so nijika reliably appears online.
   * A Playing activity renders as the profile card's "Playing" panel.
   */
  private registerPresence(): void {
    this.client.once(Events.ClientReady, () => {
      const text = this.translator?.t('replies:nijika.presence_text') ?? '';
      if (text.length === 0) return;
      this.client.user?.setPresence({
        status: 'online',
        activities: [{ name: text, type: ActivityType.Playing }],
      });
    });
  }

  protected override supportsGuildSettings(): boolean {
    return true;
  }

  protected override supportsDbInspect(): boolean {
    return true;
  }
}
