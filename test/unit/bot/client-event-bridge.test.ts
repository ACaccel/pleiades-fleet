/**
 * Unit tests for {@link ClientEventBridge}, the collaborator BaseBot
 * composes to fan Discord raw events out to handlers. Covers:
 *   1. attach wires InteractionCreate; firing routes through router
 *   2. double attach throws (contract violation — TypeError)
 *   3. detach removes every installed listener
 *   4. GuildCreate skipped when a plugin already subscribes;
 *      otherwise routed through GuildOnboardingPort
 *   5. EventDispatcher-subscribed events are forwarded onto client.on
 *      (the dispatcher's per-subscription isolation is its own concern)
 *   6. router throw → fallback reply with traceId
 *   7. sendRebootMessages is best-effort over guildInfo
 *   8. holdUntilReleased queues events until releaseStartupEvents
 */
import { Events, MessageFlags } from 'discord.js';
import type { Channel, Client, ClientEvents, Guild } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ClientEventBridge,
  STARTUP_INTERACTION_WAIT_MS,
} from '../../../src/bot/client-event-bridge';
import { ThreadModeration } from '../../../src/bot/thread-moderation';
import type { GuildInfo } from '../../../src/bot/index';
import type { Translator } from '../../../src/core/i18n';
import { createContainer } from '../../../src/core/ioc';
import { TOKENS } from '../../../src/bot/tokens';
import { systemClock } from '../../../src/core/time';
import { ok } from '../../../src/core/result';
import type { GuildOnboardingPort, InteractionRouter, PluginHost } from '../../../src/core/plugin';
import { echoTranslator, silentLogger, spyLogger } from '../../fixtures/runtime';
import { expectV2Payload, texts } from '../../fixtures/discord/v2-card';
import { EMBED_COLORS } from '../../../src/infra/discord/presentation-colors';

const silent = silentLogger();

interface FakeClientHandle {
  readonly client: Client;
  readonly listeners: Map<string, Array<(...args: unknown[]) => unknown>>;
  fire<K extends keyof ClientEvents>(event: K, ...args: unknown[]): Promise<void>;
}

const buildFakeClient = (): FakeClientHandle => {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const append = (event: string, fn: (...args: unknown[]) => unknown): void => {
    const arr = listeners.get(event) ?? [];
    arr.push(fn);
    listeners.set(event, arr);
  };
  const client = {
    user: { id: 'bot-1' },
    guilds: { cache: new Map() },
    channels: { cache: new Map() },
    on: (event: string, fn: (...args: unknown[]) => unknown) => {
      append(event, fn);
      return client;
    },
    off: (event: string, fn: (...args: unknown[]) => unknown) => {
      const arr = listeners.get(event);
      if (arr === undefined) return client;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
      return client;
    },
  } as unknown as Client;
  return {
    client,
    listeners,
    async fire(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        await fn(...args);
      }
    },
  };
};

const fakeHost = (subscribed: readonly (keyof ClientEvents)[] = []): PluginHost =>
  ({
    getEventDispatcher: () => ({
      subscribedEvents: () => subscribed,
      emit: vi.fn(async () => {}),
    }),
  }) as unknown as PluginHost;

const fakeRouter = (dispatch = vi.fn(async () => {})): InteractionRouter =>
  ({ dispatch }) as unknown as InteractionRouter;

// Params are appended so a test can see which values reached the template.
const identityTranslator: Translator = {
  ...echoTranslator(),
  t: (key, params) => (params !== undefined ? `${key}|${JSON.stringify(params)}` : key),
};

const baseConfig = (overrides: {
  host?: PluginHost;
  router?: InteractionRouter | undefined;
  guildInfo?: ReadonlyMap<string, GuildInfo>;
  suppression?: { interaction?: boolean; guildCreate?: boolean };
  onboardingPort?: GuildOnboardingPort;
  skipTranslator?: boolean;
}) => {
  const container = createContainer();
  container.registerSingleton(TOKENS.Logger, () => silent);
  container.registerSingleton(TOKENS.Clock, () => systemClock);
  if (overrides.skipTranslator !== true) {
    container.registerSingleton(TOKENS.Translator, () => identityTranslator);
  }
  if (overrides.onboardingPort !== undefined) {
    container.registerSingleton(
      TOKENS.GuildOnboardingPort,
      () => overrides.onboardingPort as GuildOnboardingPort,
    );
  }
  return {
    container,
    host: overrides.host ?? fakeHost(),
    router: overrides.router,
    guildInfo: () => overrides.guildInfo ?? new Map<string, GuildInfo>(),
    suppression: overrides.suppression,
  };
};

describe('ClientEventBridge.attach', () => {
  it('wires InteractionCreate and routes the event through the router', async () => {
    const fake = buildFakeClient();
    const dispatch = vi.fn(async () => {});
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ router: fakeRouter(dispatch) }));

    expect(fake.listeners.get(Events.InteractionCreate)?.length).toBe(1);
    expect(fake.listeners.has(Events.MessageReactionAdd)).toBe(false);
    expect(fake.listeners.has(Events.MessageReactionRemove)).toBe(false);
    const fakeInteraction = {
      isAutocomplete: () => false,
      isRepliable: () => true,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isModalSubmit: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      guildId: 'g-1',
      reply: async () => {},
    };
    await fake.fire(Events.InteractionCreate, fakeInteraction);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('throws TypeError on a second attach without an intervening detach', () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({}));
    expect(() => bridge.attach(baseConfig({}))).toThrow(TypeError);
  });

  it('does not install suppressed listeners', () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(
      baseConfig({
        suppression: { interaction: true, guildCreate: true },
      }),
    );
    expect(fake.listeners.get(Events.InteractionCreate)?.length ?? 0).toBe(0);
    expect(fake.listeners.get(Events.GuildCreate)?.length ?? 0).toBe(0);
  });
});

describe('ClientEventBridge.detach', () => {
  it('removes every listener installed by attach', () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({}));
    expect((fake.listeners.get(Events.InteractionCreate) ?? []).length).toBeGreaterThan(0);
    bridge.detach();
    for (const arr of fake.listeners.values()) {
      expect(arr.length).toBe(0);
    }
  });

  it('is safe to call without a prior attach', () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    expect(() => bridge.detach()).not.toThrow();
  });
});

describe('ClientEventBridge GuildCreate routing', () => {
  it('skips the fallback listener when a plugin already subscribes', () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ host: fakeHost([Events.GuildCreate]) }));

    // Exactly one listener exists, and it is the dispatcher forwarder
    // (not BaseBot's onboarding fallback).
    expect(fake.listeners.get(Events.GuildCreate)?.length).toBe(1);
  });

  it('routes GuildCreate through GuildOnboardingPort when no plugin owns it', async () => {
    const fake = buildFakeClient();
    const onboardGuild = vi.fn(async () => ({
      guildId: 'g-9',
      databaseConnected: false,
      commandsRegistered: false,
    }));
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ onboardingPort: { onboardGuild } }));

    await fake.fire(Events.GuildCreate, { id: 'g-9' } as Guild);
    expect(onboardGuild).toHaveBeenCalledWith('g-9');
  });
});

describe('ClientEventBridge dispatcher forwarding', () => {
  it('installs one client.on per dispatcher-subscribed event', () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ host: fakeHost([Events.MessageDelete, Events.GuildMemberUpdate]) }));

    expect(fake.listeners.get(Events.MessageDelete)?.length).toBe(1);
    expect(fake.listeners.get(Events.GuildMemberUpdate)?.length).toBe(1);
  });
});

describe('ClientEventBridge interaction error path', () => {
  it('falls back to a translated reply when the router throws', async () => {
    const fake = buildFakeClient();
    const dispatch = vi.fn(async () => {
      throw new Error('handler boom');
    });
    const replies: Array<{ content?: string }> = [];
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ router: fakeRouter(dispatch) }));
    // Register a translator on the container so the bridge can pick a
    // localised fallback content.
    const fakeInteraction = {
      isAutocomplete: () => false,
      isRepliable: () => true,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isModalSubmit: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      guildId: 'g-1',
      deferred: false,
      replied: false,
      reply: async (opts: { content?: string }) => {
        replies.push(opts);
      },
      followUp: async (opts: { content?: string }) => {
        replies.push(opts);
      },
    };
    await fake.fire(Events.InteractionCreate, fakeInteraction);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(replies.length).toBe(1);
    expect(replies[0]?.content).toMatch(/errors:unexpected/);
  });
});

describe('ClientEventBridge.sendRebootMessages', () => {
  it('sends to every sendable debug channel and swallows per-guild failures', async () => {
    const fake = buildFakeClient();
    const sends: Parameters<typeof expectV2Payload>[0][] = [];
    const sendable = {
      isSendable: () => true,
      send: async (msg: Parameters<typeof expectV2Payload>[0]) => {
        sends.push(msg);
      },
    } as unknown as Channel;
    const failing = {
      isSendable: () => true,
      send: async () => {
        throw new Error('discord 403');
      },
    } as unknown as Channel;
    const unsendable = { isSendable: () => false } as unknown as Channel;
    const guildInfo = new Map<string, GuildInfo>([
      [
        'g-ok',
        {
          bot_name: 'Botty',
          guild: { id: 'g-ok' } as Guild,
          channels: { debug: sendable },
        },
      ],
      [
        'g-fail',
        {
          bot_name: 'Botty',
          guild: { id: 'g-fail' } as Guild,
          channels: { debug: failing },
        },
      ],
      [
        'g-skip',
        {
          bot_name: 'Botty',
          guild: { id: 'g-skip' } as Guild,
          channels: { debug: unsendable },
        },
      ],
    ]);
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ guildInfo }));
    const checksFor = vi.fn((guildId: string) => [
      { state: 'ok' as const, text: `db ${guildId}` },
      { state: 'warning' as const, text: 'settings pending' },
    ]);
    await expect(bridge.sendRebootMessages(identityTranslator, checksFor)).resolves.toBeUndefined();
    expect(sends.length).toBe(1);
    // One status card per guild, one marked line per check, in the worst check's colour.
    const [card] = expectV2Payload(sends[0]!);
    expect(card?.accent_color).toBe(EMBED_COLORS.warning);
    expect(texts([card!])[0]?.split('\n')).toEqual([
      expect.stringContaining('## replies:base_bot.reboot_notice'),
      '🟢 db g-ok',
      '🟡 settings pending',
    ]);
    expect(checksFor).toHaveBeenCalledWith('g-ok');
  });
});

describe('ClientEventBridge thread moderation', () => {
  const moderatedMessage = () => ({
    id: 'message',
    guildId: 'guild',
    channel: { id: 'thread', ownerId: 'owner', isThread: () => true },
    author: { id: 'blocked-user', bot: false },
    partial: false,
    delete: vi.fn(async () => {}),
  });

  const moderation = () =>
    new ThreadModeration({
      botId: 'bot',
      logger: silent,
      translator: identityTranslator,
      isAdmin: () => false,
      getRepo: () => ({
        recordMessageSource: async () => ok(undefined),
        findMessageSource: async () => ok(undefined),
        listBlocked: async () => ok([]),
        isBlocked: async () => ok(true),
        setBlocked: async () => ok(undefined),
      }),
    });

  const observedHost = (subscribed: readonly (keyof ClientEvents)[]) => {
    const emit = vi.fn(async () => {});
    const host = {
      getEventDispatcher: () => ({ subscribedEvents: () => subscribed, emit }),
    } as unknown as PluginHost;
    return { host, emit };
  };

  it('deletes blocked messages even when no plugin subscribes to messages', async () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach({ ...baseConfig({}), moderation: moderation() });
    const target = moderatedMessage();
    await fake.fire(Events.MessageCreate, target);
    expect(target.delete).toHaveBeenCalledOnce();
    bridge.detach();
    expect(fake.listeners.get(Events.MessageCreate)).toHaveLength(0);
    expect(fake.listeners.get(Events.MessageUpdate)).toHaveLength(0);
  });

  it.each([false, true])(
    'blocks message plugin fan-out, including when deletion fails (%s)',
    async (deleteFails) => {
      const fake = buildFakeClient();
      const { host, emit } = observedHost([Events.MessageCreate]);
      const bridge = new ClientEventBridge(fake.client, silent);
      bridge.attach({ ...baseConfig({ host }), moderation: moderation() });
      const target = moderatedMessage();
      if (deleteFails) target.delete.mockRejectedValue(new Error('Missing Permissions'));
      await fake.fire(Events.MessageCreate, target);
      expect(target.delete).toHaveBeenCalledOnce();
      expect(emit).not.toHaveBeenCalled();
      expect(fake.listeners.get(Events.MessageCreate)).toHaveLength(1);
    },
  );

  it.each([Events.MessageCreate, Events.MessageUpdate] as const)(
    'deletes attributed external bot responses before %s plugin dispatch',
    async (event) => {
      const fake = buildFakeClient();
      const { host, emit } = observedHost([event]);
      const bridge = new ClientEventBridge(fake.client, silent);
      bridge.attach({ ...baseConfig({ host }), moderation: moderation() });
      const target = {
        ...moderatedMessage(),
        author: { id: 'external-bot', bot: true },
        interactionMetadata: { user: { id: 'blocked-user' } },
      };
      if (event === Events.MessageCreate) await fake.fire(event, target);
      else await fake.fire(event, target, target);
      expect(target.delete).toHaveBeenCalledOnce();
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('forwards bot responses without a reliable source', async () => {
    const fake = buildFakeClient();
    const { host, emit } = observedHost([Events.MessageCreate]);
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach({ ...baseConfig({ host }), moderation: moderation() });
    const target = { ...moderatedMessage(), author: { id: 'external-bot', bot: true } };
    await fake.fire(Events.MessageCreate, target);
    expect(target.delete).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(Events.MessageCreate, target);
  });

  it('blocks message updates without deleting messages that predate the ban', async () => {
    const fake = buildFakeClient();
    const { host, emit } = observedHost([Events.MessageUpdate]);
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach({ ...baseConfig({ host }), moderation: moderation() });
    const before = moderatedMessage();
    const after = moderatedMessage();
    await fake.fire(Events.MessageUpdate, before, after);
    expect(emit).not.toHaveBeenCalled();
    expect(before.delete).not.toHaveBeenCalled();
    expect(after.delete).not.toHaveBeenCalled();
  });

  it('forwards allowed message creates and updates once', async () => {
    const fake = buildFakeClient();
    const { host, emit } = observedHost([Events.MessageCreate, Events.MessageUpdate]);
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach({ ...baseConfig({ host }), moderation: moderation() });
    const target = { ...moderatedMessage(), author: { id: 'owner', bot: false } };
    await fake.fire(Events.MessageCreate, target);
    await fake.fire(Events.MessageUpdate, target, target);
    expect(emit.mock.calls).toEqual([
      [Events.MessageCreate, target],
      [Events.MessageUpdate, target, target],
    ]);
    expect(target.delete).not.toHaveBeenCalled();
  });

  it('preserves unmoderated message forwarding when disabled', async () => {
    const fake = buildFakeClient();
    const { host, emit } = observedHost([Events.MessageCreate]);
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ host }));
    const target = moderatedMessage();
    await fake.fire(Events.MessageCreate, target);
    expect(emit).toHaveBeenCalledWith(Events.MessageCreate, target);
    expect(target.delete).not.toHaveBeenCalled();
  });

  it('rejects blocked interactions before router dispatch', async () => {
    const fake = buildFakeClient();
    const dispatch = vi.fn(async () => {});
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach({ ...baseConfig({ router: fakeRouter(dispatch) }), moderation: moderation() });
    const target = {
      guildId: 'guild',
      channelId: 'thread',
      channel: moderatedMessage().channel,
      user: { id: 'blocked-user' },
      isAutocomplete: () => false,
      isRepliable: () => true,
      reply: vi.fn(async () => {}),
    };
    await fake.fire(Events.InteractionCreate, target);
    expect(target.reply).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('ClientEventBridge failure isolation', () => {
  const gateThatThrows = (failure: Error) => ({
    allowMessage: async () => true,
    allowInteraction: async () => {
      throw failure;
    },
  });

  it('logs a failing interaction gate under the interaction guild and keeps the listener alive', async () => {
    const fake = buildFakeClient();
    const logger = spyLogger();
    const failure = new Error('gate down');
    const bridge = new ClientEventBridge(fake.client, logger);
    bridge.attach({
      ...baseConfig({ router: fakeRouter() }),
      punishments: gateThatThrows(failure) as never,
    });

    await fake.fire(Events.InteractionCreate, { guildId: 'g-7', isRepliable: () => false });
    await fake.fire(Events.InteractionCreate, { guildId: null, isRepliable: () => false });

    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      { component: 'router', err: failure },
      'router: interaction handling failed',
    );
  });

  it('logs a failing guild onboarding instead of rejecting the event', async () => {
    const fake = buildFakeClient();
    const logger = spyLogger();
    const failure = new Error('db unreachable');
    const bridge = new ClientEventBridge(fake.client, logger);
    bridge.attach(
      baseConfig({
        onboardingPort: {
          onboardGuild: async () => {
            throw failure;
          },
        },
      }),
    );

    await expect(fake.fire(Events.GuildCreate, { id: 'g-9' } as Guild)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith({ err: failure }, 'errorLogger');
  });

  it('ignores events delivered by a listener that outlived detach', async () => {
    const fake = buildFakeClient();
    const onboardGuild = vi.fn(async () => ({
      guildId: 'g-9',
      databaseConnected: false,
      commandsRegistered: false,
    }));
    const dispatch = vi.fn(async () => {});
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ router: fakeRouter(dispatch), onboardingPort: { onboardGuild } }));
    const interactionListener = fake.listeners.get(Events.InteractionCreate)![0]!;
    const guildListener = fake.listeners.get(Events.GuildCreate)![0]!;
    bridge.detach();

    await interactionListener({ guildId: 'g-1', isRepliable: () => true });
    await guildListener({ id: 'g-9' });

    expect(dispatch).not.toHaveBeenCalled();
    expect(onboardGuild).not.toHaveBeenCalled();
  });
});

describe('ClientEventBridge without a router', () => {
  const interactionOf = (overrides: Record<string, unknown>) => ({
    guildId: 'g-1',
    isAutocomplete: () => false,
    isRepliable: () => true,
    reply: vi.fn(async () => {}),
    ...overrides,
  });

  it('answers a command privately that the bot is not ready', async () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ router: undefined }));
    const interaction = interactionOf({});

    await fake.fire(Events.InteractionCreate, interaction);

    expect(interaction.reply).toHaveBeenCalledExactlyOnceWith({
      content: 'errors:command.handler_not_initialised',
      flags: MessageFlags.Ephemeral,
    });
  });

  it.each([
    ['an autocomplete', { isAutocomplete: () => true }],
    ['an interaction that cannot be replied to', { isRepliable: () => false }],
  ])('stays silent for %s', async (_name, overrides) => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ router: undefined }));
    const interaction = interactionOf(overrides);

    await fake.fire(Events.InteractionCreate, interaction);

    expect(interaction.reply).not.toHaveBeenCalled();
  });
});

describe('ClientEventBridge router failure replies', () => {
  const failingRouter = () =>
    fakeRouter(
      vi.fn(async () => {
        throw new Error('handler boom');
      }),
    );
  const interactionOf = (overrides: Record<string, unknown>) => ({
    guildId: 'g-1',
    isAutocomplete: () => false,
    isRepliable: () => true,
    deferred: false,
    replied: false,
    reply: vi.fn(async () => {}),
    followUp: vi.fn(async () => {}),
    ...overrides,
  });

  it('follows up privately when the interaction was already acknowledged', async () => {
    const fake = buildFakeClient();
    const bridge = new ClientEventBridge(fake.client, silent);
    bridge.attach(baseConfig({ router: failingRouter() }));
    const interaction = interactionOf({ deferred: true });

    await fake.fire(Events.InteractionCreate, interaction);

    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).toHaveBeenCalledExactlyOnceWith({
      content: expect.stringMatching(/^errors:unexpected\|\{"traceId":"[0-9a-f]{8}"\}$/),
      flags: MessageFlags.Ephemeral,
    });
  });

  it('records a skipped error reply when Discord refuses it', async () => {
    const fake = buildFakeClient();
    const logger = spyLogger();
    const bridge = new ClientEventBridge(fake.client, logger);
    bridge.attach(baseConfig({ router: failingRouter() }));
    const interaction = interactionOf({
      reply: vi.fn(async () => {
        throw new Error('Unknown interaction');
      }),
    });

    await fake.fire(Events.InteractionCreate, interaction);

    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('reply_skipped'));
  });

  it('only logs when the interaction cannot be replied to', async () => {
    const fake = buildFakeClient();
    const logger = spyLogger();
    const bridge = new ClientEventBridge(fake.client, logger);
    bridge.attach(baseConfig({ router: failingRouter() }));
    const interaction = interactionOf({ isRepliable: () => false });

    await fake.fire(Events.InteractionCreate, interaction);

    expect(logger.error).toHaveBeenCalledOnce();
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
  });
});

describe('ClientEventBridge reboot notices without setup', () => {
  it('sends nothing before attach', async () => {
    const bridge = new ClientEventBridge(buildFakeClient().client, silent);
    await expect(bridge.sendRebootMessages(identityTranslator)).resolves.toBeUndefined();
  });

  it('lists no checks by default and skips a guild whose notice translates to nothing', async () => {
    const sent: unknown[] = [];
    const channel = {
      isSendable: () => true,
      send: async (message: unknown) => {
        sent.push(message);
      },
    } as unknown as Channel;
    const info = (id: string): [string, GuildInfo] => [
      id,
      { bot_name: 'Botty', guild: { id } as Guild, channels: { debug: channel } },
    ];
    const bridge = new ClientEventBridge(buildFakeClient().client, silent);
    bridge.attach(baseConfig({ guildInfo: new Map([info('g-1')]) }));

    await bridge.sendRebootMessages(identityTranslator);
    expect(sent).toHaveLength(1);

    const silentTranslator: Translator = { ...identityTranslator, t: () => '' };
    await bridge.sendRebootMessages(silentTranslator);
    expect(sent).toHaveLength(1);
  });
});

describe('ClientEventBridge startup hold', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const interactionOf = (overrides: Record<string, unknown> = {}) => ({
    guildId: 'g-1',
    isAutocomplete: () => false,
    isRepliable: () => true,
    reply: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
    ...overrides,
  });

  const heldBridge = (router: InteractionRouter | undefined, host: PluginHost = fakeHost()) => {
    const fake = buildFakeClient();
    const logger = spyLogger();
    const bridge = new ClientEventBridge(fake.client, logger);
    bridge.attach({ ...baseConfig({ router, host }), holdUntilReleased: true });
    return { fake, bridge, logger };
  };

  it('holds events until release, then serves them in arrival order', async () => {
    const order: string[] = [];
    const emit = vi.fn(async (event: string) => {
      order.push(event);
    });
    const dispatch = vi.fn(async () => {
      order.push('interaction');
    });
    const host = {
      getEventDispatcher: () => ({
        subscribedEvents: () => [Events.MessageReactionAdd, Events.GuildMemberAdd],
        emit,
      }),
    } as unknown as PluginHost;
    const { fake, bridge } = heldBridge(fakeRouter(dispatch), host);

    await fake.fire(Events.MessageReactionAdd, {}, {});
    await fake.fire(Events.InteractionCreate, interactionOf());
    await fake.fire(Events.GuildMemberAdd, {});
    expect(order).toEqual([]);

    bridge.releaseStartupEvents();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([Events.MessageReactionAdd, 'interaction', Events.GuildMemberAdd]);

    await fake.fire(Events.GuildMemberAdd, {});
    expect(order).toHaveLength(4);
  });

  it('tells the user to retry an interaction startup could not serve in time', async () => {
    const dispatch = vi.fn(async () => {});
    const { fake, bridge } = heldBridge(fakeRouter(dispatch));
    const interaction = interactionOf();

    await fake.fire(Events.InteractionCreate, interaction);
    await vi.advanceTimersByTimeAsync(STARTUP_INTERACTION_WAIT_MS);

    expect(interaction.reply).toHaveBeenCalledExactlyOnceWith({
      content: 'errors:command.handler_not_initialised',
      flags: MessageFlags.Ephemeral,
    });
    bridge.releaseStartupEvents();
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('answers an expired autocomplete with no choices', async () => {
    const { fake } = heldBridge(fakeRouter(vi.fn(async () => {})));
    const interaction = interactionOf({ isAutocomplete: () => true });

    await fake.fire(Events.InteractionCreate, interaction);
    await vi.advanceTimersByTimeAsync(STARTUP_INTERACTION_WAIT_MS);

    expect(interaction.respond).toHaveBeenCalledExactlyOnceWith([]);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('records a skipped reply when Discord refuses the expiry notice', async () => {
    const { fake, logger } = heldBridge(fakeRouter(vi.fn(async () => {})));
    const interaction = interactionOf({
      reply: vi.fn(async () => {
        throw new Error('Unknown interaction');
      }),
    });

    await fake.fire(Events.InteractionCreate, interaction);
    await vi.advanceTimersByTimeAsync(STARTUP_INTERACTION_WAIT_MS);

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('ops:router.reply_skipped'));
  });

  it('drops held events on detach', async () => {
    const dispatch = vi.fn(async () => {});
    const { fake, bridge } = heldBridge(fakeRouter(dispatch));
    const interaction = interactionOf();
    const listener = fake.listeners.get(Events.InteractionCreate)![0]!;

    await listener(interaction);
    bridge.detach();
    bridge.releaseStartupEvents();
    await vi.advanceTimersByTimeAsync(STARTUP_INTERACTION_WAIT_MS);

    expect(dispatch).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
  });
});
