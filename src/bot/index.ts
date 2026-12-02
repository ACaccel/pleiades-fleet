/**
 * `BaseBot` — thin lifecycle owner.
 *
 * BaseBot is a small orchestrator composed with three single-purpose
 * collaborators:
 *
 *   - {@link GuildRegistrar} — assembles `GuildInfo` from the Discord
 *     cache + bot config (`registerAll`).
 *   - {@link ClientEventBridge} — Adapter from `client.on(...)` raw
 *     events to router dispatch, plugin EventDispatcher, and the
 *     GuildCreate fallback.
 *   - {@link GuildDbConnector} — owns per-guild Mongo connection
 *     fan-out and failure normalisation.
 *
 * BaseBot itself stages plugins (`use`), wires the IoC container,
 * builds the PluginHost, runs the startup phases in order, and tears
 * them down in reverse for `shutdown`. Subclasses extend by registering
 * plugins in their constructor and by overriding `eventBridgeSuppression`.
 */
import type { Channel, Client, Guild, Role } from 'discord.js';
import { Events } from 'discord.js';
import type { Job } from 'node-schedule';

import type { ButtonHandler } from '@button';
import { registerButtons } from '@button';
import type { Command } from '@cmd';
import { getSlashCommandClass, registerCommands } from '@cmd';
import { assertTimeZone } from '../core/archive/stats';
import type { ModalHandler } from '@modal';
import { registerModals } from '@modal';
import type { SSMHandler, SelectMenuInteraction } from '@select-menu';
import { registerSSMs } from '@select-menu';

import { createBootstrapLogger, loadEnv, type Env } from '../core/config';
import { ConfigurationError } from '../core/errors';
import type { GuildRegistry } from './guild-registry';
import type { Translator } from '../core/i18n';
import {
  bindTranslator,
  createDefaultTranslator,
  isLocale,
  DEFAULT_LOCALE,
  GuildLocaleContext,
  type Locale,
} from '../core/i18n';
import type { asGuildId } from '../core/ids';
import { createContainer, type ServiceContainer } from '../core/ioc';
import { rebootChecks, type OpsCheck } from '../application/ops/status-notice';
import { installProcessHandlers, logError, logSystem, ops, type Logger } from '../core/logger';
import {
  createPermissionRankPolicy,
  InteractionRouter,
  PluginHost,
  type PermissionRankConfig,
  type PermissionRankPolicy,
  type Plugin,
} from '../core/plugin';
import { systemClock, type Clock } from '../core/time';
import { CardRefreshCoalescer, type CardRefresher } from '../core/scheduling';
import { MongoConnectionManager, type ConnectionManager } from '../infra/mongo/connection-manager';
import { buildRepos, type Repos } from '../persistence/repositories';
import type { ArchiveOwner } from '../persistence/connection';
import type { ModelCatalog } from '../infra/llm/models-catalog';
import type { DefaultModelResolver } from '../infra/llm/default-model-resolver';
import type { FeedPlatformRegistry } from '../infra/social-feed';
import type { ArchiveControlFactory } from '../application/archive/control';
import type { DbInspectService } from '../application/db-inspect/service';
import type { GalleryReaderService } from '../application/gallery-reader/service';
import type { GuildSettingsService } from '../application/guild-settings/service';

import { ClientEventBridge, type ClientEventBridgeSuppression } from './client-event-bridge';
import { installClientSafetyListeners } from './client-safety-listeners';
import { GuildDbConnector } from './guild-db-connector';
import { BaseBotGuildOnboardingPort } from './guild-onboarding';
import { GuildRegistrar } from './guild-registrar';
import { resolveLocalesDir } from './locales-dir';
import {
  createChannelLoggingMiddleware,
  createDispatchMiddleware,
  createGuildLocaleMiddleware,
} from './middlewares';
import { TOKENS, type ReposFactory } from './tokens';
import { ServiceReadiness } from './service-readiness';
import { parseThreadModerationConfig, ThreadModeration } from './thread-moderation';
import { PunishmentGate } from './punishment-gate';
import { MemberPunishments } from '../application/moderation-vote/member-punishments';

/**
 * Process-wide pool of {@link MongoConnectionManager}s keyed by base
 * URI. Two BaseBots sharing a URI reuse the same manager (and thus
 * the same per-guild connection pool), and tests / multi-cluster
 * setups that pass distinct URIs get distinct managers.
 */
/** The `/db` command, hosted only by personalities that support it. */
const DB_INSPECT_COMMAND = 'db';

const sharedConnectionManagers = new Map<string, MongoConnectionManager>();
const sharedConnectionManagerForUri = (
  uri: string,
  recoveryIntervalMs?: number,
  archiveOwner?: ArchiveOwner,
): MongoConnectionManager => {
  const poolKey = `${archiveOwner ?? 'reader'}:${uri}`;
  const existing = sharedConnectionManagers.get(poolKey);
  if (existing !== undefined) return existing;
  const created = new MongoConnectionManager(
    uri,
    undefined,
    undefined,
    recoveryIntervalMs,
    archiveOwner,
  );
  sharedConnectionManagers.set(poolKey, created);
  return created;
};

export interface Config {
  /** Optional bot-scoped thread moderation, validated during construction. */
  thread_moderation?: unknown;
  /** Discord user ids granted bot-admin privileges (e.g. `/ai_whitelist_*`). */
  admin?: string[];
  guilds?: Record<string, GuildConfig>;
  commands?: string[];
  /**
   * Default display locale for this bot's user-facing text. Optional —
   * omit to use the framework default (`zh-TW`). Supported values are
   * the members of `SUPPORTED_LOCALES` (`'zh-TW' | 'en'`). Typed as a
   * plain `string` because it arrives from untrusted `config.json`; it
   * is validated with `isLocale` in `buildHost`, and an unsupported
   * value is ignored with a warning and falls back to the default.
   */
  language?: string;
  /**
   * IANA time zone for calendar boundaries and local times in reports,
   * such as `/traffic` day buckets and heat maps. Defaults to `UTC`;
   * an unknown zone fails construction.
   */
  timeZone?: string;
}

export interface GuildInfo {
  readonly bot_name: string;
  readonly guild: Guild;
  readonly channels?: Readonly<Record<string, Channel>>;
  readonly roles?: Readonly<Record<string, Role>>;
  /** Per-guild repository bag built from the IoC container at connect time. */
  readonly repos?: Repos;
}

interface GuildConfig {
  /**
   * Symbolic channel-name -> Discord channel id. Optional: a guild that
   * omits it (or omits the whole `guilds` block) keeps every feature but
   * silently skips channel-bound side effects — debug logging and the
   * guild-event mirror have nothing to send to. `GuildRegistrar` resolves
   * a missing map to an empty record; consumers null-check downstream.
   */
  channels?: Record<string, string>;
  /** Symbolic role-name -> Discord role id. Optional, same semantics as {@link channels}. */
  roles?: Record<string, string>;
  /**
   * Privacy / clearance ranks for this guild's channels and roles, plus the
   * per-feature channel-rank ceilings. Consumed by {@link
   * TOKENS.PermissionRankPolicy}. Distinct from {@link roles} above: that map
   * is symbolic-name -> id for `GuildRegistry.getRole`, whereas
   * `permission_rank.roles` is keyed by raw Discord role id (the form
   * `member.roles.cache.keys()` yields) -> numeric rank. Optional; an omitted
   * block ranks every channel / user 0 and suppresses nothing.
   */
  permission_rank?: PermissionRankConfig;
}

/**
 * Thin lifecycle owner. Wires the IoC container, stages plugins, then
 * delegates Guild registration, Discord event fan-out, and per-guild
 * Mongo lifecycle to the three injected collaborators
 * ({@link GuildRegistrar}, {@link ClientEventBridge},
 * {@link GuildDbConnector}). Subclasses register plugins in their
 * constructor and override the `protected` hook declared at the bottom
 * of this class.
 */
export abstract class BaseBot<TConfig extends Config = Config> {
  // ---- public state (handlers read these) ----
  /**
   * Composition-root IoC container. Owned by BaseBot, populated in
   * the constructor with `ConnectionManager` + `ReposFactory`. Other
   * layers must NOT import this container — handlers reach repos via
   * `bot.getRepos(guildId)`. The eslint `no-restricted-imports`
   * rule enforces the constraint.
   */
  public readonly container: ServiceContainer;
  public client: Client;
  public clientId: string;
  /** Discord user ids granted bot-admin privileges; resolved from `config.admin`. */
  public adminIds: string[] = [];
  public readonly threadModerationEnabled: boolean;
  /** Validated IANA zone from `config.timeZone`; `UTC` when unset. */
  private readonly operatorTimeZone: string;
  private readonly guildLocaleContext = new GuildLocaleContext((guildId) => {
    const general = guildId ? this.guildSettings?.get(guildId)?.settings.general : undefined;
    return {
      language:
        general?.language && general.language !== 'inherit'
          ? general.language
          : isLocale(this.config.language)
            ? this.config.language
            : DEFAULT_LOCALE,
      timeZone: general?.timeZone ?? this.operatorTimeZone,
    };
  });
  public get timeZone(): string {
    return this.guildLocaleContext.current.timeZone;
  }
  public get language(): Locale {
    return this.guildLocaleContext.current.language;
  }
  public withGuildContext<T>(guildId: string | undefined, callback: () => T): T {
    return this.guildLocaleContext.run(guildId, callback);
  }
  public config: TConfig;

  /**
   * Backing store for guild metadata. Private (ECMAScript hard-private)
   * so no caller outside BaseBot can mutate it. Read access goes through
   * {@link getGuildInfo} / {@link getAllGuildInfo} / {@link getRepos};
   * writes go through {@link setGuildInfo} / {@link attachRepos}, both
   * of which are private and reachable only from this class.
   */
  readonly #guildInfo = new Map<string, GuildInfo>();

  /** Look up one guild's info. Returns undefined when unregistered. */
  public getGuildInfo(guildId: string): Readonly<GuildInfo> | undefined {
    const info = this.#guildInfo.get(guildId);
    if (!info || !this.guildSettings) return info;
    const snapshot = this.guildSettings.get(guildId);
    const channels = { ...info.channels };
    for (const slot of ['debug', 'event', 'giveaway'] as const) {
      delete channels[slot];
      const id = snapshot?.settings.channels[slot];
      const channel = id ? info.guild.channels.cache.get(id) : undefined;
      if (channel && channel.guildId === guildId) channels[slot] = channel;
    }
    return { ...info, channels };
  }

  public get guildSettings(): GuildSettingsService | undefined {
    return this.container.tryResolve(TOKENS.GuildSettings);
  }

  private settingsInitialGuildIds: readonly string[] | undefined;
  private settingsRecoveryTimer: ReturnType<typeof setTimeout> | undefined;

  private startGuildSettingsRecovery(): void {
    if (!this.guildSettings || this.settingsRecoveryTimer) return;
    const schedule = (): void => {
      if (this.shuttingDown) return;
      this.settingsRecoveryTimer = setTimeout(() => {
        this.settingsRecoveryTimer = undefined;
        void (async (): Promise<void> => {
          try {
            const settings = this.guildSettings;
            if (!settings) return;
            if (!settings.initialized) await this.hydrateGuildSettings();
            else
              await Promise.all(
                [...this.#guildInfo].map(async ([id, info]) => {
                  if (!info.repos || settings.get(id)) return;
                  try {
                    await settings.refreshGuild(id);
                  } catch (error: unknown) {
                    logError(this.logger, id, error);
                  }
                }),
              );
            this.publishServiceReadiness();
          } finally {
            schedule();
          }
        })().catch((error: unknown) => logError(this.logger, null, error));
      }, this.env?.MONGO_RECOVERY_INTERVAL_MS ?? 60000);
      this.settingsRecoveryTimer.unref();
    };
    schedule();
  }

  private async hydrateGuildSettings(guildId?: string): Promise<void> {
    const settings = this.guildSettings;
    if (!settings) return;
    this.settingsInitialGuildIds ??= [...this.#guildInfo.keys()];
    try {
      if (!settings.initialized) await settings.initialize(this.settingsInitialGuildIds);
      if (guildId !== undefined) await settings.ensureGuild(guildId);
      else {
        await Promise.all(
          [...this.#guildInfo.keys()].map(async (id) => {
            try {
              await settings.ensureGuild(id);
            } catch (error: unknown) {
              logError(this.logger, id, error);
            }
          }),
        );
      }
    } catch (error: unknown) {
      logError(this.logger, guildId ?? null, error);
    }
  }

  /** Readonly view over every registered guild. */
  public getAllGuildInfo(): ReadonlyMap<string, Readonly<GuildInfo>> {
    if (!this.guildSettings) return this.#guildInfo;
    return new Map([...this.#guildInfo.keys()].map((id) => [id, this.getGuildInfo(id)!]));
  }

  /** Convenience accessor for the common case of just needing repos. */
  public getRepos(guildId: string): Repos | undefined {
    return this.#guildInfo.get(guildId)?.repos;
  }

  /**
   * Register / replace one guild's slot. Private to BaseBot — only
   * BaseBot itself (via `handleClientReady`) and the in-package
   * onboarding port reach it. The port uses
   * {@link registerGuildSlotInternal} which forwards here.
   */
  private setGuildInfo(guildId: string, info: GuildInfo): void {
    this.#guildInfo.set(guildId, info);
  }

  /**
   * Update a guild's `bot_name` after a successful `/change_avatar`
   * flip. A narrow seam exposed so handlers do not need (and are not
   * allowed) to reach into the underlying map. No-op when the slot
   * has not been registered.
   */
  public updateBotName(guildId: string, botName: string): void {
    const existing = this.#guildInfo.get(guildId);
    if (existing === undefined) return;
    this.#guildInfo.set(guildId, { ...existing, bot_name: botName });
  }

  /**
   * Composition-root-only seam for the `BaseBotGuildOnboardingPort` to
   * publish a freshly built `GuildInfo` slot when a guild is joined at
   * runtime. Not part of the public BaseBot surface — handlers and
   * plugins MUST read through {@link getGuildInfo} and never call this.
   *
   * @internal
   */
  public registerGuildSlotInternal(guildId: string, info: GuildInfo): void {
    this.setGuildInfo(guildId, info);
  }

  /**
   * Attach a freshly-built repos bag to an existing guild slot. Private
   * to BaseBot. No-op when the slot has not been registered yet — the
   * design always registers the guild before connecting its DB.
   */
  private attachRepos(guildId: string, repos: Repos): void {
    const existing = this.#guildInfo.get(guildId);
    if (existing === undefined) return;
    this.#guildInfo.set(guildId, { ...existing, repos });
  }

  public commandHandlers: Map<string, Command> = new Map();
  public buttonHandlers: Map<string, ButtonHandler> = new Map();
  public modalHandlers: Map<string, ModalHandler> = new Map();
  public ssmHandlers: Map<string, SSMHandler<SelectMenuInteraction>> = new Map();
  private defaultHelpMessage = '';
  public get helpMessage(): string {
    return this.guildLocaleContext.active && this.helpMessageKey && this.translator
      ? this.translator.t(this.helpMessageKey)
      : this.defaultHelpMessage;
  }
  public set helpMessage(value: string) {
    this.defaultHelpMessage = value;
  }

  /**
   * Backing store for the bot's scheduled jobs. Private so the container
   * binding below is the single way in: plugins reach it as
   * `TOKENS.JobMap`, handler-side bridges as {@link jobMap}, and both
   * land on this one map.
   */
  readonly #jobs = new Map<string, Job>();

  /** Backing store for {@link memberPunishments}; bound as `TOKENS.MemberPunishments`. */
  readonly #punishments = new MemberPunishments();

  /** Backing store for {@link cardRefresher}; bound as `TOKENS.CardRefresher`. */
  readonly #cards = new CardRefreshCoalescer({
    onError: (error, key) =>
      this.logger?.warn(
        { err: error instanceof Error ? error : new Error(String(error)), card: key },
        'card refresh failed',
      ),
  });

  /**
   * Bot-scoped LLM {@link ModelCatalog}. Resolved from the IoC
   * container on every access: `LlmChatPlugin.init` publishes
   * it under `TOKENS.ModelCatalog` through `ctx.registerInstance`,
   * and bots that do not register the plugin see `undefined`. The
   * `/ai settings` handler reaches the live model list through this
   * getter so the prior `listProviderModels` module-global is no
   * longer needed.
   */
  public get modelCatalog(): ModelCatalog | undefined {
    return this.container.tryResolve<ModelCatalog>(TOKENS.ModelCatalog);
  }

  /**
   * Bot-scoped {@link DefaultModelResolver}, published by
   * `LlmChatPlugin.init`. Handlers (notably `ai_whitelist_add`) read
   * the cheapest still-listed default model through this getter; bots
   * without LlmChatPlugin see `undefined` and fall back to the static
   * `DEFAULT_MODELS` seed.
   */
  public get defaultModelResolver(): DefaultModelResolver | undefined {
    return this.container.tryResolve<DefaultModelResolver>(TOKENS.DefaultModelResolver);
  }

  /**
   * Bot-scoped {@link FeedPlatformRegistry}, registered by the
   * composition root from its `social_feed.platforms` block. The
   * `/feed_*` commands read it through this getter rather than the
   * container; bots that do not configure the feature see `undefined`.
   */
  public get feedPlatformRegistry(): FeedPlatformRegistry | undefined {
    return this.container.tryResolve<FeedPlatformRegistry>(TOKENS.FeedPlatformRegistry);
  }

  /**
   * Bot-scoped {@link PermissionRankPolicy}. Built once from static
   * config in the constructor and registered eagerly under
   * `TOKENS.PermissionRankPolicy`; resolved here on demand. Handlers
   * (notably `/traffic`) read the operator-defined channel / user
   * privacy ranking through this getter rather than touching the
   * container or `TOKENS` directly — the same boundary `getRepos`
   * enforces for repositories. `undefined` only in the pre-`run()`
   * window before the container is wired.
   */
  public get permissionRankPolicy(): PermissionRankPolicy | undefined {
    return this.container.tryResolve<PermissionRankPolicy>(TOKENS.PermissionRankPolicy);
  }

  /**
   * Builds a guild's archive control service. Registered under
   * `TOKENS.ArchiveControlFactory` by the msg-archive composition root only;
   * other bots see `undefined`. The `/archive` command and panel buttons
   * build their per-guild service through this getter.
   */
  public get archiveControlFactory(): ArchiveControlFactory | undefined {
    return this.container.tryResolve<ArchiveControlFactory>(TOKENS.ArchiveControlFactory);
  }

  /**
   * Read-only database inspection for `/db`, published by the db-inspect
   * plugin that only nijika registers; `undefined` elsewhere and when the
   * plugin failed to open its read-only connection.
   */
  public get dbInspectService(): DbInspectService | undefined {
    return this.container.tryResolve<DbInspectService>(TOKENS.DbInspectService);
  }

  /**
   * Paged gallery reader behind the nhentai, wnacg and E-Hentai previews, published by
   * the social-link-preview plugin; `undefined` when gallery previews are
   * off or the bot does not run the plugin.
   */
  public get galleryReader(): GalleryReaderService | undefined {
    return this.container.tryResolve<GalleryReaderService>(TOKENS.GalleryReader);
  }

  /** Bot-scoped {@link Translator}. Undefined only in the pre-`run()` window. */
  public translator: Translator | undefined;

  /** Bot-scoped structured logger. Undefined only in the pre-`run()` window. */
  public logger: Logger | undefined;

  /** Typed, validated process environment. Undefined when env validation failed at boot. */
  public env: Env | undefined;

  // ---- protected hook fields ----

  /**
   * Translator key for the bot's `/help` body. Subclasses set this in
   * their constructor; {@link run} resolves it once the translator is
   * loaded and stores the rendered string in {@link helpMessage}.
   * Holding the key (rather than the rendered text) in subclasses
   * keeps composition roots CJK-free, which the i18n scanner enforces.
   */
  protected helpMessageKey?: string;

  /**
   * Catalog section (for example `replies:nijika`) holding this bot's
   * `persona_name` and `vote_flavor`, so shared command text can speak
   * as the right character. Unset falls back to `replies:persona`.
   */
  protected personaSection?: string;
  /** How shared command text refers to this bot, such as "虹夏大天使". */
  private defaultPersonaName = '';
  public get personaName(): string {
    return this.guildLocaleContext.active && this.translator
      ? this.translator.t(`${this.personaSection ?? 'replies:persona'}.persona_name`)
      : this.defaultPersonaName;
  }
  public set personaName(value: string) {
    this.defaultPersonaName = value;
  }
  /** The bot's closing line on a `/ban_user` vote call; may be empty. */
  private defaultVoteFlavor = '';
  public get voteFlavor(): string {
    return this.guildLocaleContext.active && this.translator
      ? this.translator.t(`${this.personaSection ?? 'replies:persona'}.vote_flavor`)
      : this.defaultVoteFlavor;
  }
  public set voteFlavor(value: string) {
    this.defaultVoteFlavor = value;
  }

  /**
   * Whether this personality hosts the read-only `/db` inspection. Read
   * during construction, so an override must return a constant.
   */
  protected supportsDbInspect(): boolean {
    return false;
  }

  /** Archive mutation authority is granted only by the worker composition root. */
  protected archiveOwner(): ArchiveOwner | undefined {
    return undefined;
  }

  /** Built inside {@link run}; consumed by the {@link ClientEventBridge}. */
  protected interactionRouter: InteractionRouter | undefined;

  private readonly token: string;
  private readonly mongoURI?: string;
  private readonly localesDir: string;
  private readonly pendingPlugins: Plugin[] = [];
  private pluginHost: PluginHost | undefined;

  // ---- collaborators ----
  private readonly guildRegistrar: GuildRegistrar;
  private readonly clientEventBridge: ClientEventBridge;
  private readonly guildDbConnector: GuildDbConnector;
  private shuttingDown = false;
  private serviceReadiness: ServiceReadiness | undefined;
  private readyLifecycleSucceeded = false;
  private readonly retryServiceReadiness = (): void => {
    // discord.js marks the whole client ready after emitting shardReady.
    queueMicrotask(() => this.publishServiceReadiness());
  };

  public constructor(
    client: Client,
    token: string,
    mongoURI: string,
    clientId: string,
    config: TConfig,
    localesDir: string = resolveLocalesDir(),
  ) {
    this.token = token;
    this.mongoURI = mongoURI;
    this.client = client;
    this.clientId = clientId;
    this.config = config;
    this.adminIds = config.admin ?? [];
    // A misspelled or retired command name would otherwise be skipped
    // silently and surface only as "command not found" for members.
    const unknownCommands = (config.commands ?? []).filter(
      (name) => getSlashCommandClass(name) === undefined,
    );
    if (unknownCommands.length > 0) {
      throw new Error(`Unknown command(s) in config.commands: ${unknownCommands.join(', ')}`);
    }
    if ((config.commands ?? []).includes(DB_INSPECT_COMMAND) && !this.supportsDbInspect()) {
      throw new Error(`config.commands: ${DB_INSPECT_COMMAND} is available only on nijika`);
    }
    if ((config.commands ?? []).includes('settings') && !this.supportsGuildSettings()) {
      throw new Error('config.commands: settings is available only on tomori and nijika');
    }
    this.operatorTimeZone = config.timeZone ?? 'UTC';
    try {
      assertTimeZone(this.timeZone);
    } catch (err) {
      throw new Error(`Unknown config.timeZone: ${this.timeZone}`, { cause: err });
    }
    this.threadModerationEnabled = parseThreadModerationConfig(config.thread_moderation);
    if (this.threadModerationEnabled && !mongoURI) {
      throw new Error('thread_moderation.enabled requires MONGO_URI');
    }
    // The composition root injects the locales path; `core/i18n`
    // does not resolve it from `__dirname`. Subclasses get the
    // canonical monorepo layout for free via the default and can
    // override the parameter for bespoke deployments (e.g.
    // npm-packaged bundle, alternative content root).
    this.localesDir = localesDir;

    this.container = createContainer();
    // Logger is the first registration so downstream factories may
    // resolve it for their own structured logs. Bound with
    // `{ bot: clientId }` so every line carries the bot identity.
    this.container.registerSingleton(TOKENS.Logger, () =>
      createBootstrapLogger({ bot: this.clientId }),
    );
    // ConnectionManager is process-shared via
    // `sharedConnectionManagerForUri` — one pool per URI keeps
    // multi-bot processes from opening duplicate Mongo connections.
    //
    // A database-free bot (gopher: empty `mongoURI`) leaves the token
    // unbound rather than binding a factory that throws. That is what
    // makes the documented `connectionManager` getter contract true —
    // `tryResolve` returns `undefined` instead of propagating the
    // factory's throw to every null-checking caller.
    const uri = this.mongoURI;
    if (uri !== undefined && uri.length > 0) {
      this.container.registerSingleton(TOKENS.ConnectionManager, () =>
        sharedConnectionManagerForUri(
          uri,
          this.env?.MONGO_RECOVERY_INTERVAL_MS,
          this.archiveOwner(),
        ),
      );
    }
    const reposFactory: ReposFactory = async (guildId: ReturnType<typeof asGuildId>) => {
      const cm = this.container.resolve<ConnectionManager>(TOKENS.ConnectionManager);
      const guildConn = await cm.getConnection(guildId);
      return buildRepos(guildConn);
    };
    this.container.registerSingleton(TOKENS.ReposFactory, () => reposFactory);
    this.container.registerSingleton(TOKENS.Clock, () => systemClock);
    // GuildRegistry is a read-only view over `#guildInfo` so
    // plugins reach guild lookup without holding a BaseBot reference.
    const guildRegistry: GuildRegistry = {
      getRepos: (guildId) => this.#guildInfo.get(guildId)?.repos,
      getChannel: (guildId, name) => this.getGuildInfo(guildId)?.channels?.[name],
      getRole: (guildId, name) => this.#guildInfo.get(guildId)?.roles?.[name],
      listGuildIds: () => Array.from(this.#guildInfo.keys()),
    };
    this.container.registerSingleton(TOKENS.GuildRegistry, () => guildRegistry);
    this.container.registerSingleton(TOKENS.DiscordClient, () => this.client);
    this.container.registerSingleton(TOKENS.JobMap, () => this.#jobs);
    this.container.registerSingleton(TOKENS.CardRefresher, () => this.#cards);
    this.container.registerSingleton(TOKENS.MemberPunishments, () => this.#punishments);
    this.container.registerSingleton(
      TOKENS.GuildOnboardingPort,
      () => new BaseBotGuildOnboardingPort(this),
    );
    // PermissionRankPolicy is built ONCE from static config here (eagerly, not
    // lazily) so a malformed `permission_rank` block fails fast at
    // construction, and so event-time consumers never observe an unbuilt
    // policy.
    const permissionRankByGuild: Record<string, PermissionRankConfig | undefined> = {};
    for (const [guildId, guildConfig] of Object.entries(this.config.guilds ?? {})) {
      permissionRankByGuild[guildId] = guildConfig.permission_rank;
    }
    const permissionRankPolicy = createPermissionRankPolicy(permissionRankByGuild);
    this.container.registerSingleton(TOKENS.PermissionRankPolicy, () => permissionRankPolicy);

    // Construct collaborators with a bootstrap logger so they have a
    // structured sink before the bot-scoped Logger is wired in `run()`.
    // The bootstrap logger from the container is the same instance
    // `setupContainer` exposes as `this.logger`, so log ownership stays
    // single-sourced.
    const bootstrapLogger = this.container.resolve<Logger>(TOKENS.Logger);
    this.guildRegistrar = new GuildRegistrar(this.client, this.clientId, bootstrapLogger);
    this.clientEventBridge = new ClientEventBridge(this.client, bootstrapLogger);
    this.guildDbConnector = new GuildDbConnector(this.container, this.mongoURI, bootstrapLogger);
  }

  // ---- typed accessors handlers read through ----

  /**
   * Live shared {@link ConnectionManager}. Returns `undefined` only
   * in the pre-`run()` window or when the bot was constructed without
   * a `MONGO_URI`; handler callsites null-check before reading.
   */
  public get connectionManager(): ConnectionManager | undefined {
    return this.container.tryResolve<ConnectionManager>(TOKENS.ConnectionManager);
  }

  /**
   * The canonical read-only view over this bot's guild slots — the same
   * object plugins resolve as `TOKENS.GuildRegistry`. Each handler-side
   * `deps-from-bot` bridge into a shared feature service reads it here
   * instead of rebuilding an adapter, so the plugin and its commands
   * observe one lookup implementation. Registered in the constructor, so it resolves from
   * the moment the bot exists.
   */
  public get guildRegistry(): GuildRegistry {
    return this.container.resolve<GuildRegistry>(TOKENS.GuildRegistry);
  }

  /**
   * This bot's scheduled jobs — the same map plugins resolve as
   * `TOKENS.JobMap`. See {@link guildRegistry} for why the accessor
   * routes through the container.
   */
  public get jobMap(): Map<string, Job> {
    return this.container.resolve<Map<string, Job>>(TOKENS.JobMap);
  }

  /**
   * This bot's live-card edit coalescer — the same instance plugins resolve
   * as `TOKENS.CardRefresher`.
   */
  public get cardRefresher(): CardRefresher {
    return this.container.resolve<CardRefresher>(TOKENS.CardRefresher);
  }

  /**
   * This bot's `/ban_user` punishments in force — the same index plugins
   * resolve as `TOKENS.MemberPunishments`.
   */
  public get memberPunishments(): MemberPunishments {
    return this.container.resolve<MemberPunishments>(TOKENS.MemberPunishments);
  }

  /**
   * The bot-scoped logger, narrowed. {@link logger} is optional only to
   * describe the pre-`run()` window; every interaction- or event-driven
   * caller runs long after `setupContainer` bound it, so this accessor
   * hands them a `Logger` instead of an `undefined` they would have to
   * cast away. Reaching the throw means a caller ran before startup —
   * a programmer error, raised as `TypeError` per the convention in
   * `core/ids.ts`.
   */
  public requireLogger(): Logger {
    const logger = this.logger;
    if (logger === undefined) {
      throw new TypeError('BaseBot.requireLogger: called before run() bound the logger');
    }
    return logger;
  }

  // ---- lifecycle ----

  /**
   * Stage a plugin for registration. Fluent for subclass constructors.
   */
  public use(plugin: Plugin): this {
    this.pendingPlugins.push(plugin);
    return this;
  }

  /** Expose the host for tests / inspection. Undefined before {@link run}. */
  public getPluginHost(): PluginHost | undefined {
    return this.pluginHost;
  }

  public getMongoURI(): string | undefined {
    return this.mongoURI;
  }

  public getToken(): string {
    return this.token;
  }

  /**
   * Orchestrator. Walks the startup phases in dependency order:
   *
   *   1. setupContainer       — env, logger, process safety nets
   *   2. buildHost            — translator, router, host.initAll
   *   3. armReadyLatch        — register ClientReady listener (deferred)
   *   4. login                — Discord side
   *   5. host.startAll        — collect plugin event subscriptions
   *   6. clientEventBridge.attach — wire raw + dispatcher listeners
   *   7. releaseReadyLatch    — unblock (or abort) the deferred
   *                             ClientReady body
   */
  public run = async (callback?: () => Promise<void>): Promise<void> => {
    const rootLogger = this.setupContainer();
    if (this.env?.PLEIADES_READY_FILE !== undefined) {
      this.serviceReadiness = new ServiceReadiness(this.env.PLEIADES_READY_FILE);
      this.client.on(Events.ShardReady, this.retryServiceReadiness);
      this.client.on(Events.ShardResume, this.retryServiceReadiness);
    }
    const host = await this.buildHost(rootLogger);
    const releaseReadyLatch = this.armReadyLatch(callback);
    let startupSucceeded = false;
    try {
      await this.login();
      // start runs after login but BEFORE the bridge attaches — the
      // dispatcher's subscription list stabilises inside startAll().
      await host.startAll();
      this.clientEventBridge.attach({
        container: this.container,
        host,
        router: this.interactionRouter,
        guildInfo: () => this.getAllGuildInfo(),
        suppression: this.eventBridgeSuppression(),
        // Only `/ban_user` adds punishments, so other bots skip the gate.
        ...((this.config.commands ?? []).includes('ban_user')
          ? {
              punishments: new PunishmentGate({
                punishments: this.#punishments,
                logger: rootLogger,
                translator: this.translator,
                isAdmin: (userId) => this.isAdmin(userId),
              }),
            }
          : {}),
        ...(this.threadModerationEnabled && this.translator
          ? {
              moderation: new ThreadModeration({
                botId: this.clientId,
                logger: rootLogger,
                translator: this.translator,
                getRepo: (guildId) => this.getRepos(guildId)?.threadModeration,
                isAdmin: (userId) => this.isAdmin(userId),
              }),
            }
          : {}),
      });
      startupSucceeded = true;
    } finally {
      // The latch is released on every path, carrying whether startup
      // actually completed. Never releasing it would strand a
      // `ClientReady` that fired before a later phase threw; releasing
      // it as a success would send that handler off to register guilds
      // and commands on a bot whose plugin host failed to start and
      // whose event bridge never attached — concurrently with the
      // caller's `process.exit(1)`.
      releaseReadyLatch(startupSucceeded);
    }
  };

  /**
   * Reverse-order shutdown:
   *
   *   pluginHost.shutdownAll → clientEventBridge.detach
   *     → client.destroy → ConnectionManager.closeAll
   *
   * Best-effort: each step is wrapped so one failure does not abort
   * the rest of the teardown.
   */
  public shutdown = async (): Promise<void> => {
    this.shuttingDown = true;
    if (this.settingsRecoveryTimer) clearTimeout(this.settingsRecoveryTimer);
    this.settingsRecoveryTimer = undefined;
    this.guildDbConnector.stopRecovery();
    this.detachServiceReadinessListeners();
    try {
      this.serviceReadiness?.stop();
    } catch (err: unknown) {
      logError(this.logger, null, err);
    }
    const log = this.container.tryResolve<Logger>(TOKENS.Logger);
    if (this.pluginHost !== undefined) {
      try {
        await this.pluginHost.shutdownAll();
      } catch (e: unknown) {
        log?.warn(
          { err: e instanceof Error ? e : new Error(String(e)) },
          'shutdown: pluginHost.shutdownAll threw; continuing teardown',
        );
      }
    }
    try {
      this.clientEventBridge.detach();
    } catch (e: unknown) {
      log?.warn(
        { err: e instanceof Error ? e : new Error(String(e)) },
        'shutdown: clientEventBridge.detach threw',
      );
    }
    try {
      this.client.destroy();
    } catch (e: unknown) {
      log?.warn(
        { err: e instanceof Error ? e : new Error(String(e)) },
        'shutdown: client.destroy threw',
      );
    }
    // A database-free bot leaves the token unbound, so `tryResolve`
    // yields `undefined` and there is nothing to close.
    try {
      const cm = this.container.tryResolve<ConnectionManager>(TOKENS.ConnectionManager);
      await cm?.closeAll();
    } catch (e: unknown) {
      log?.warn(
        { err: e instanceof Error ? e : new Error(String(e)) },
        'shutdown: connection manager closeAll threw',
      );
    }
  };

  /**
   * Open (or reuse) the per-guild MongoDB connection and populate
   * `guildInfo[g].repos`. Delegates to the {@link GuildDbConnector}
   * collaborator. Re-throws on failure so existing callers
   * (`connectGuildDB`, the {@link BaseBotGuildOnboardingPort}) keep
   * their prior control-flow semantics.
   */
  public connectOneGuild = async (guildId: string): Promise<void> => {
    const slot = this.#guildInfo.get(guildId);
    if (slot === undefined) return;
    const repos = await this.guildDbConnector.connectOne(guildId);
    if (repos !== undefined) {
      this.attachRepos(guildId, repos);
      await this.hydrateGuildSettings(guildId);
    }
  };

  /**
   * Fan-out per-guild Mongo connect across `guildInfo`. Delegates to
   * the {@link GuildDbConnector} collaborator.
   */
  public connectGuildDB = async (): Promise<void> => {
    await this.guildDbConnector.connectAll(this.#guildInfo, (guildId, repos) =>
      this.attachRepos(guildId, repos),
    );
    await this.hydrateGuildSettings();
  };

  // ---- subclass hooks ----

  protected supportsGuildSettings(): boolean {
    return false;
  }

  /** Invalidate in-memory drafts/cache only; persistent settings survive rejoin. */
  protected invalidateGuildRuntime(guildId: string): void {
    this.guildSettings?.forgetGuild(guildId);
    this.#guildInfo.delete(guildId);
  }

  /**
   * Subclass hook controlling which {@link ClientEventBridge}
   * listeners are installed. Default installs every listener. Bots
   * that opt out of an interaction class (the LLM-only `Konata`, the
   * worker-style `MsgArchive`) override this and flip the relevant
   * flags to `true`. Suppression is declared through this single hook
   * rather than by overriding per-listener methods, so BaseBot keeps
   * one explicit opt-out surface instead of scattered listener stubs.
   */
  protected eventBridgeSuppression(): ClientEventBridgeSuppression {
    return {};
  }

  // ---- private orchestration helpers ----

  /**
   * Phase 1: bind structured logger, install process safety nets,
   * load typed Env. Returns the bot-scoped logger so the caller can
   * hand it to phase 2 without resolving the container twice.
   */
  private setupContainer(): Logger {
    const rootLogger = this.container.resolve<Logger>(TOKENS.Logger);
    this.logger = rootLogger;
    installProcessHandlers({
      logger: rootLogger,
      gracefulShutdown: () => this.shutdown(),
    });
    // Connection-layer safety net: keep a transient gateway socket reset
    // (ECONNRESET / "socket hang up") from escaping as an uncaughtException
    // that would crash the whole process. Installed here so it spans the
    // client's full lifecycle, including login (see client-safety-listeners).
    installClientSafetyListeners({ client: this.client, logger: rootLogger });
    try {
      // An empty `mongoURI` means the bot was built without a database
      // (e.g. gopher), matching how `GuildDbConnector` / `ConnectionManager`
      // already treat `undefined`-or-empty. Without the length check an
      // empty string would (wrongly) demand a valid `MONGO_URI` here.
      const env = loadEnv({
        exitOnFailure: false,
        requireDb: this.mongoURI !== undefined && this.mongoURI.length > 0,
      });
      this.container.registerSingleton(TOKENS.Env, () => env);
      this.env = env;
    } catch (envErr: unknown) {
      rootLogger.warn(
        { err: envErr instanceof Error ? envErr : new Error(String(envErr)) },
        'BaseBot.run: typed Env load failed; TOKENS.Env will be unbound. Plugins requiring it (e.g. LlmChatPlugin) will fail at init.',
      );
    }
    return rootLogger;
  }

  /**
   * Phase 2: resolve the Translator, assemble the InteractionRouter
   * Chain-of-Responsibility, build the PluginHost, register pending
   * plugins, run host `initAll()`.
   */
  private async buildHost(rootLogger: Logger): Promise<PluginHost> {
    // Per-bot display language: drive the translator's locale from the
    // bot's `config.json`. An unsupported value is rejected here (rather
    // than silently producing missing-key fallbacks downstream) and the
    // translator reverts to DEFAULT_LOCALE.
    const configuredLocale = isLocale(this.config.language) ? this.config.language : undefined;
    if (this.config.language !== undefined && configuredLocale === undefined) {
      rootLogger.warn(
        { language: this.config.language },
        'BaseBot.buildHost: config.language is not a supported locale; falling back to DEFAULT_LOCALE.',
      );
    }
    const translator = this.guildLocaleContext.translator(
      await createDefaultTranslator({
        localesDir: this.localesDir,
        fallbackLocale: configuredLocale,
      }),
    );
    this.container.registerSingleton(TOKENS.Translator, () => translator);
    this.translator = translator;
    if (this.helpMessageKey !== undefined) {
      this.helpMessage = translator.t(this.helpMessageKey);
    }
    const personaSection = this.personaSection ?? 'replies:persona';
    this.personaName = translator.t(`${personaSection}.persona_name`);
    this.voteFlavor = translator.t(`${personaSection}.vote_flavor`);
    // Assemble the Chain-of-Responsibility interaction router: the
    // terminal dispatch stage followed by the observability stage.
    this.interactionRouter = new InteractionRouter();
    this.interactionRouter.use(createGuildLocaleMiddleware(this));
    this.interactionRouter.use(createDispatchMiddleware(this));
    this.interactionRouter.use(
      createChannelLoggingMiddleware(this, {
        policy: this.container.resolve(TOKENS.PermissionRankPolicy),
      }),
    );

    const host = new PluginHost({
      container: this.container,
      logger: rootLogger,
      translator,
      clock: this.container.resolve<Clock>(TOKENS.Clock),
    });
    for (const plugin of this.pendingPlugins) {
      host.register(plugin);
    }
    this.pluginHost = host;
    await host.initAll();
    return host;
  }

  /**
   * Phase 3 prelude: register the `ClientReady` listener BEFORE
   * `client.login()` so a fast-firing ready event is not missed. The
   * latch lets the handler observe a fully-set-up host (startAll
   * done, bridge attached) before invoking `host.readyAll()`, and
   * carries a success flag so a failed startup aborts the handler
   * rather than running it against half-wired state.
   */
  private armReadyLatch(callback?: () => Promise<void>): (startupSucceeded: boolean) => void {
    let releaseReadyLatch: (startupSucceeded: boolean) => void = () => {};
    const readyLatch = new Promise<boolean>((resolve) => {
      releaseReadyLatch = resolve;
    });
    this.client.once(Events.ClientReady, async () => {
      const startupSucceeded = await readyLatch;
      // A failed startup is terminal (see `runOrExit`); proceeding here
      // would build guild state on a half-wired bot that is about to
      // exit.
      if (!startupSucceeded) return;
      await this.handleClientReady(callback);
    });
    return releaseReadyLatch;
  }

  /**
   * What the reboot notice reports for one guild, checked once commands and
   * handlers are registered: the guild database (when the bot uses one), the
   * server settings (when it has a panel) and the loaded commands.
   */
  private rebootChecksFor(guildId: string): OpsCheck[] {
    const disabled = this.mongoURI ? this.guildDbConnector.isDisabled(guildId) : undefined;
    return rebootChecks(bindTranslator(this.translator), {
      ...(this.mongoURI
        ? {
            database:
              disabled !== undefined
                ? { kind: 'disabled', traceId: disabled.traceId }
                : {
                    kind:
                      this.#guildInfo.get(guildId)?.repos === undefined ? 'pending' : 'connected',
                  },
          }
        : {}),
      ...(this.guildSettings === undefined
        ? {}
        : { settingsLoaded: this.guildSettings.get(guildId) !== undefined }),
      commands: this.commandHandlers.size,
    });
  }

  /**
   * Body of the `clientReady` handler. Runs guild registration, Mongo
   * fan-out, handler-registry build-out, reboot fan-out, the optional
   * caller callback, and finally `host.readyAll()`.
   */
  private async handleClientReady(callback?: () => Promise<void>): Promise<void> {
    try {
      const registered = this.guildRegistrar.registerAll(this.config);
      for (const [guildId, info] of Object.entries(registered)) {
        this.setGuildInfo(guildId, info);
      }
      this.settingsInitialGuildIds ??= [...this.#guildInfo.keys()];
      await this.guildDbConnector.connectAll(this.#guildInfo, (guildId, repos) =>
        this.attachRepos(guildId, repos),
      );
      await this.hydrateGuildSettings();
      if (this.shuttingDown) return;
      await registerCommands(this);
      await registerButtons(this);
      await registerSSMs(this);
      await registerModals(this);
      await this.clientEventBridge.sendRebootMessages(this.translator, (guildId) =>
        this.rebootChecksFor(guildId),
      );
      if (callback !== undefined) {
        await callback();
      }
      if (this.shuttingDown) return;
      // readyAll runs AFTER clientReady so plugins observe a
      // fully-online client when their `onReady` hook fires.
      // Failures here are logged but never fatal — the bot is
      // already serving, mirroring the host docstring policy.
      let pluginsReady = true;
      if (this.pluginHost !== undefined) {
        try {
          await this.pluginHost.readyAll();
        } catch (readyErr: unknown) {
          pluginsReady = false;
          logError(this.logger, null, readyErr);
        }
      }
      if (this.shuttingDown) return;
      this.readyLifecycleSucceeded = pluginsReady;
      this.startGuildSettingsRecovery();
      this.publishServiceReadiness();
      this.guildDbConnector.startRecovery(
        this.#guildInfo,
        (guildId, repos) => this.attachRepos(guildId, repos),
        async (guildId) => {
          await this.hydrateGuildSettings(guildId);
          await this.pluginHost?.guildDatabaseReady(guildId);
          this.publishServiceReadiness();
        },
        this.env?.MONGO_RECOVERY_INTERVAL_MS ?? 60_000,
      );
    } catch (err) {
      logError(this.logger, null, err);
    }
  }

  /** Publish startup readiness only after every joined guild has its required repos. */
  private publishServiceReadiness(): void {
    if (this.serviceReadiness === undefined || this.shuttingDown || !this.readyLifecycleSucceeded)
      return;
    if (!this.client.isReady() || (this.pluginHost?.getDisabledPlugins().length ?? 0) > 0) return;
    for (const guildId of this.client.guilds.cache.keys()) {
      const info = this.#guildInfo.get(guildId);
      if (info === undefined || (this.mongoURI && info.repos === undefined)) return;
      if (this.mongoURI && this.guildDbConnector.isDisabled(guildId) !== undefined) return;
      if (this.guildSettings && !this.guildSettings.get(guildId)) return;
    }
    try {
      this.serviceReadiness.publish();
      this.detachServiceReadinessListeners();
    } catch (err: unknown) {
      // A marker write failure must not prevent database recovery from starting.
      logError(this.logger, null, err);
    }
  }

  private detachServiceReadinessListeners(): void {
    if (this.serviceReadiness === undefined) return;
    this.client.off(Events.ShardReady, this.retryServiceReadiness);
    this.client.off(Events.ShardResume, this.retryServiceReadiness);
  }

  /**
   * Phase 4: Discord side of the login dance.
   *
   * Both failure paths raise a `ConfigurationError` and reject so
   * `run()` aborts instead of continuing into `startAll()` /
   * `connectGuildDB()` with a half-attached client. Treated as a
   * startup-time configuration failure (bad token, network, or a
   * gateway handshake that never produced a `client.user`).
   */
  private async login(): Promise<void> {
    try {
      await this.client.login(this.token);
    } catch (cause) {
      const error = new ConfigurationError({
        code: 'BOT_LOGIN_FAILED',
        messageKey: 'errors:bot.login_failed',
        messageParams: { clientId: this.clientId },
        context: { operation: 'BaseBot.login', input: { clientId: this.clientId } },
        cause,
      });
      logError(this.logger, null, error);
      throw error;
    }
    if (this.client.user === null) {
      const error = new ConfigurationError({
        code: 'BOT_LOGIN_NO_USER',
        messageKey: 'errors:bot.login_no_user',
        messageParams: { clientId: this.clientId },
        context: { operation: 'BaseBot.login', input: { clientId: this.clientId } },
      });
      logError(this.logger, null, error);
      throw error;
    }
    logSystem(this.logger, ops.bot.online(this.client.user.displayName));
  }

  /** True when `userId` is one of this bot's configured admins. */
  public isAdmin(userId: string): boolean {
    return this.adminIds.includes(userId);
  }
}
