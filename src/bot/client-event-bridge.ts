/**
 * Adapter between Discord's raw `client.on(...)` event stream and the
 * bot's internal dispatch surfaces (the InteractionRouter and the plugin
 * EventDispatcher).
 *
 * Pattern: Adapter — the bridge owns one direction only (Discord →
 * domain). Every per-event branch is a thin translation that hands off
 * to a typed seam; the bridge holds no domain state.
 *
 * Single attach point with a matching `detach` so tests can build a
 * bridge per spec without leaking listeners. Re-attach without detach
 * is a contract violation and throws `ConfigurationError`.
 */
import { randomUUID } from 'node:crypto';

import { MessageFlags } from 'discord.js';
import type { Client, ClientEvents, Guild, Interaction } from 'discord.js';
import { Events } from 'discord.js';

import { withGuildContext, type Translator } from '../core/i18n';
import { type ServiceContainer, type ServiceToken } from '../core/ioc';
import { logError, logGuildEvent, logSystem, ops, type Logger } from '../core/logger';
// Audit-log coverage:
//   - `interaction_create` lines emit from `createChannelLoggingMiddleware`.
//   - `message_update` / `message_delete` / `guild_member_update` /
//     `guild_create` lines emit from `GuildEventsPlugin`. A bulk purge
//     emits a `message_delete` line tagged `source: 'bulk'` for each
//     message whose cached attachments were rescued — Discord sends no
//     per-message delete for those, so it is the only record of them.
import type {
  GuildOnboardingPort,
  InteractionContext,
  InteractionRouter,
  PluginHost,
} from '../core/plugin';
import type { Clock } from '../core/time';

import type { GuildInfo } from './index';
import { TOKENS } from './tokens';
import { opsStatusMessage, type OpsCheck } from '../application/ops/status-notice';
import { logHandlerError } from '../infra/discord/reply-for-error';
import type { PunishmentGate } from './punishment-gate';
import { StartupEventQueue } from './startup-event-queue';
import type { ThreadModeration } from './thread-moderation';
import { guildIdForInteraction } from '../core/plugin/event-guild';

/**
 * How long a held interaction may wait for startup. Discord drops an
 * interaction that is not acknowledged within three seconds, so past this
 * point the user is told to retry while a reply can still reach them.
 */
export const STARTUP_INTERACTION_WAIT_MS = 2000;

/**
 * Per-bot suppression flags. A subclass that does not want one of the
 * bridge's raw listeners installed flips the corresponding bit (for
 * example: `msg-archive` opts out of every interactive event).
 */
export interface ClientEventBridgeSuppression {
  /** When true the InteractionCreate listener is not installed. */
  readonly interaction?: boolean;
  /** When true the fallback GuildCreate listener is not installed. */
  readonly guildCreate?: boolean;
}

/**
 * Static configuration passed to {@link ClientEventBridge.attach}. The
 * bridge resolves every other dependency it needs through `container`.
 */
interface ClientEventBridgeConfig {
  /** `/vote timeout` punishments, enforced in every channel of the guild. */
  readonly punishments?: PunishmentGate;
  readonly moderation?: ThreadModeration;
  readonly container: ServiceContainer;
  readonly host: PluginHost;
  readonly router: InteractionRouter | undefined;
  /** Live view over the bot's `guildInfo` — read only. */
  readonly guildInfo: () => ReadonlyMap<string, GuildInfo>;
  readonly suppression?: ClientEventBridgeSuppression;
  /**
   * When true, every event is held in arrival order until
   * {@link ClientEventBridge.releaseStartupEvents} is called. BaseBot sets it
   * because the gateway delivers events before guild repositories connect.
   */
  readonly holdUntilReleased?: boolean;
}

/** A pre-fan-out check that may consume a message or an interaction. */
type EventGate = Pick<ThreadModeration, 'allowMessage' | 'allowInteraction'>;

/** Captured (event, listener) pair so {@link detach} can `off()` cleanly. */
interface Subscription {
  readonly event: keyof ClientEvents;
  /** Any listener; it is only handed back to `client.off` for its own `event`. */
  readonly listener: (...args: never) => unknown;
}

export class ClientEventBridge {
  private readonly client: Client;
  private readonly logger: Logger;
  private config: ClientEventBridgeConfig | undefined;
  private readonly subscriptions: Subscription[] = [];
  private startupQueue: StartupEventQueue | undefined;

  public constructor(client: Client, logger: Logger) {
    this.client = client;
    this.logger = logger;
  }

  /**
   * Install every raw Discord listener and forward every plugin
   * EventDispatcher subscription onto `client.on`. Must be called
   * exactly once between attach / detach cycles — a duplicate attach
   * surfaces as `ConfigurationError` with a stable code so callers
   * can distinguish a contract violation from a transient bug.
   *
   * Must be invoked AFTER `host.startAll()` resolves; the dispatcher
   * subscription list is only stable from that point.
   */
  public attach(config: ClientEventBridgeConfig): void {
    if (this.config !== undefined) {
      // Contract violation, not a domain failure — see
      // project-conventions §5: invariant breaches use native
      // TypeError. The stable code lives in the message so
      // callers / test fixtures can grep for it.
      throw new TypeError(
        'ClientEventBridge.attach: EVENT_BRIDGE_ALREADY_ATTACHED — call detach() before re-attaching.',
      );
    }
    this.config = config;
    if (config.holdUntilReleased === true) {
      this.startupQueue = new StartupEventQueue(this.logger);
    }
    this.installRawListeners(config);
    this.installDispatcherForwarders(config.host);
  }

  /**
   * Remove every listener installed by {@link attach}. Safe to call
   * more than once and safe to call before any attach — tests / the
   * shutdown path may invoke it speculatively.
   */
  public detach(): void {
    for (const sub of this.subscriptions) {
      // discord.js's typed `off` requires the event-key narrowed
      // tuple; the captured listener carries the matching shape.
      this.client.off(sub.event, sub.listener as never);
    }
    this.subscriptions.length = 0;
    this.startupQueue?.discard();
    this.startupQueue = undefined;
    this.config = undefined;
  }

  /**
   * Run the events held since {@link attach} and deliver later ones directly.
   * Call it once the bot can serve events, and also when startup fails, so
   * held events are never stranded. A no-op when nothing is being held.
   */
  public releaseStartupEvents(): void {
    this.startupQueue?.release();
  }

  /**
   * For each guild whose `debug` channel is sendable, send the localised
   * reboot notice: a status container with one line per startup check from
   * `checksFor`. Best-effort: per-guild failures only log — one broken debug
   * channel must not delay `pluginHost.readyAll`.
   */
  public async sendRebootMessages(
    translator: Translator,
    checksFor: (guildId: string) => readonly OpsCheck[] = () => [],
  ): Promise<void> {
    const guildInfo = this.config?.guildInfo() ?? new Map<string, GuildInfo>();
    await Promise.all(
      Array.from(guildInfo.values()).map((slot) =>
        withGuildContext(translator, slot.guild.id, async () => {
          try {
            const debugChannel = slot.channels?.debug;
            if (debugChannel === undefined || !debugChannel.isSendable()) return;
            const heading = translator.t('replies:base_bot.reboot_notice', {
              botName: slot.bot_name,
            });
            if (heading.length === 0) return;
            await debugChannel.send(opsStatusMessage(heading, checksFor(slot.guild.id)));
          } catch (err) {
            logError(this.logger, slot.guild.id, err);
          }
        }),
      ),
    );
  }

  /** Install the raw `client.on(...)` branches the bridge owns. */
  private installRawListeners(config: ClientEventBridgeConfig): void {
    const suppress = config.suppression ?? {};

    if (suppress.interaction !== true) {
      this.on(
        Events.InteractionCreate,
        async (interaction: Interaction) => {
          await this.onInteraction(interaction).catch((err) => {
            logError(this.logger, interaction.guildId ?? null, err, {
              component: 'router',
              message: 'interaction handling failed',
            });
          });
        },
        (interaction: Interaction) => this.replyStillStarting(interaction),
      );
    }

    // BaseBot historically wired no-op default listeners for the
    // message events so subclasses could override; that wiring is
    // gone — plugins subscribe through the EventDispatcher when
    // they care. Skipping the no-ops here keeps client.on listener
    // counts at their minimum.

    // GuildMemberUpdate has no BaseBot-owned behaviour; plugins
    // subscribe through the dispatcher. The dispatcher forwarder
    // (below) handles it for any plugin that subscribes.

    // Fallback GuildCreate listener — only when no plugin owns the
    // event and the bot has not opted out (msg-archive / konata
    // pass suppression.guildCreate = true).
    if (suppress.guildCreate !== true && !this.dispatcherSubscribesTo(Events.GuildCreate)) {
      this.on(Events.GuildCreate, async (guild: Guild) => {
        await this.onGuildCreate(guild).catch((err) => {
          logError(this.logger, guild.id ?? null, err);
        });
      });
    }
  }

  /**
   * Install one `client.on(event, dispatcher.emit)` per plugin
   * subscription. The dispatcher already does per-subscription error
   * isolation; wrapping its `emit` in `void` keeps the discord.js
   * listener signature `(...args) => void` happy.
   */
  private installDispatcherForwarders(host: PluginHost): void {
    const dispatcher = host.getEventDispatcher();
    const gates = this.gates();
    const events = dispatcher.subscribedEvents();
    // Gates run in order and the first refusal stops the event, so a punished
    // member's message is deleted once and never reaches a plugin.
    const allowMessage = async (
      message: Parameters<EventGate['allowMessage']>[0],
      deleteNewMessage: boolean,
    ): Promise<boolean> => {
      for (const gate of gates) {
        if (!(await gate.allowMessage(message, deleteNewMessage))) return false;
      }
      return true;
    };
    if (gates.length > 0) {
      // Moderation must also run on bots with no message-producing plugins.
      this.on(Events.MessageCreate, async (message) => {
        try {
          if (await allowMessage(message, true)) {
            await dispatcher.emit(Events.MessageCreate, message);
          }
        } catch (err) {
          logError(this.logger, message.guildId, err);
        }
      });
      this.on(Events.MessageUpdate, async (before, after) => {
        try {
          if (await allowMessage(after, false)) {
            await dispatcher.emit(Events.MessageUpdate, before, after);
          }
        } catch (err) {
          logError(this.logger, after.guildId, err);
        }
      });
    }
    for (const event of events) {
      if (gates.length > 0 && (event === Events.MessageCreate || event === Events.MessageUpdate))
        continue;
      this.on(event, (...args: ClientEvents[typeof event]) => {
        void dispatcher.emit(event, ...args);
      });
    }
  }

  /** The configured pre-fan-out gates: the cheap in-memory punishments first. */
  private gates(): readonly EventGate[] {
    const gates: EventGate[] = [];
    if (this.config?.punishments) gates.push(this.config.punishments);
    if (this.config?.moderation) gates.push(this.config.moderation);
    return gates;
  }

  /** True when a plugin already subscribes to `event`. */
  private dispatcherSubscribesTo(event: keyof ClientEvents): boolean {
    const host = this.config?.host;
    if (host === undefined) return false;
    return host.getEventDispatcher().subscribedEvents().includes(event);
  }

  /**
   * Capture a (event, listener) pair, install it via `client.on`, and
   * remember it so {@link detach} can mirror the removal. While startup
   * events are held the listener is queued instead of run; `onExpire`
   * answers an event that cannot wait longer than
   * {@link STARTUP_INTERACTION_WAIT_MS}.
   */
  private on<K extends keyof ClientEvents>(
    event: K,
    listener: (...args: ClientEvents[K]) => void | Promise<void>,
    onExpire?: (...args: ClientEvents[K]) => void | Promise<void>,
  ): void {
    const installed = (...args: ClientEvents[K]): void | Promise<void> => {
      const queue = this.startupQueue;
      if (queue?.holding !== true) return listener(...args);
      queue.hold(
        () => listener(...args),
        onExpire === undefined
          ? undefined
          : { afterMs: STARTUP_INTERACTION_WAIT_MS, onExpire: () => onExpire(...args) },
      );
    };
    this.client.on(event, installed);
    this.subscriptions.push({ event, listener: installed });
  }

  /** Tell the user to retry an interaction that startup could not serve in time. */
  private async replyStillStarting(interaction: Interaction): Promise<void> {
    const translator = this.config?.container.tryResolve<Translator>(TOKENS.Translator);
    try {
      if (interaction.isAutocomplete()) {
        await interaction.respond([]);
      } else if (interaction.isRepliable() && translator !== undefined) {
        await withGuildContext(translator, guildIdForInteraction(interaction), () =>
          interaction.reply({
            content: translator.t('errors:command.handler_not_initialised'),
            flags: MessageFlags.Ephemeral,
          }),
        );
      }
    } catch (err) {
      logSystem(this.logger, ops.router.replySkipped(String(err)));
    }
  }

  private async onInteraction(interaction: Interaction): Promise<void> {
    const translator = this.config?.container.tryResolve<Translator>(TOKENS.Translator);
    const sourceGuildId = guildIdForInteraction(interaction);
    await withGuildContext(translator, sourceGuildId, () => this.onScopedInteraction(interaction));
  }

  private async onScopedInteraction(interaction: Interaction): Promise<void> {
    const config = this.config;
    if (config === undefined) return;
    for (const gate of this.gates()) {
      if (!(await gate.allowInteraction(interaction))) return;
    }
    // Pre-router defensive path: BaseBot calls `attach` only after
    // the router is built; the branch here keeps the bridge
    // robust under unit-test setups that drive it directly.
    const router = config.router;
    if (router === undefined) {
      if (!interaction.isAutocomplete() && interaction.isRepliable()) {
        const translator = config.container.resolve<Translator>(TOKENS.Translator);
        await interaction.reply({
          content: translator.t('errors:command.handler_not_initialised'),
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }
    const translator = config.container.resolve<Translator>(TOKENS.Translator);
    const rootLogger = config.container.resolve<Logger>(TOKENS.Logger);
    const clock = config.container.resolve<Clock>(TOKENS.Clock);
    // First 8 chars of a v4 UUID — pure random, no
    // birthday-paradox collisions like `Math.random().toString(36)`.
    const traceId = randomUUID().slice(0, 8);
    const ctx: InteractionContext = {
      interaction,
      traceId,
      logger: rootLogger.child({ traceId }),
      translator,
      clock,
      resolve: <T>(token: ServiceToken<T>): T => config.container.resolve<T>(token),
      state: new Map<string, unknown>(),
    };
    try {
      await router.dispatch(ctx);
    } catch (err) {
      // A dispatch-chain throw must still produce a user-visible
      // reply. Surface the traceId so support tickets correlate
      // to the structured log line.
      logHandlerError(this.logger, interaction, interaction.guildId, err, traceId);
      if (interaction.isRepliable()) {
        const content =
          translator.t('errors:unexpected', { traceId }) ?? `Internal error (traceId=${traceId}).`;
        try {
          if (interaction.deferred || interaction.replied) {
            await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
          } else {
            await interaction.reply({ content, flags: MessageFlags.Ephemeral });
          }
        } catch (replyErr) {
          logSystem(this.logger, ops.router.replySkipped(String(replyErr)));
        }
      }
    }
  }

  private async onGuildCreate(guild: Guild): Promise<void> {
    const container = this.config?.container;
    if (container === undefined) return;
    const port = container.resolve<GuildOnboardingPort>(TOKENS.GuildOnboardingPort);
    await port.onboardGuild(guild.id);
    // Bridge owns this fallback path only when no plugin subscribes
    // to GuildCreate; emit the audit-log line so the file sink files
    // it under the per-guild directory. Logged after onboarding so
    // a failed connect surfaces as a separate `logError` upstream.
    logGuildEvent(
      this.logger,
      guild.id,
      'guild_create',
      {
        guildId: guild.id,
        ownerId: guild.ownerId,
        memberCount: guild.memberCount,
      },
      guild.name,
    );
  }
}
