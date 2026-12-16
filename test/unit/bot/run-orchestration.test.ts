/**
 * Contract baseline: `BaseBot.run()` end-to-end startup sequence.
 *
 * The spec drives a minimal subclass with no plugins through `run()`
 * using a fake Discord client, no Mongo URI, and the default
 * translator, and asserts:
 *
 *   - `run()` resolves without throwing.
 *   - The bot exposes `logger`, `translator`, `container`, plugin host.
 *   - The fake client received exactly one `login(...)` call.
 *   - The `ClientReady` body wires guildInfo for every cached guild.
 *   - Eight raw `client.on(...)` listeners are installed for the
 *     interaction / 3x message / 2x reaction / memberUpdate / guildCreate
 *     events that BaseBot owns (guildCreate listener is conditional on
 *     no plugin owning the event — this spec has no plugins).
 *   - The optional `run(callback)` parameter runs inside `ClientReady`.
 */
/* eslint-disable import-x/first */
import { Events } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'discord.js';

// Stub the handler barrels: their real registry.generated.ts files eagerly
// load every command module, hitting a `Command` base-class circular-import
// hazard when used from a unit/integration test outside the deploy flow.
// `vi.mock` is hoisted above the BaseBot import below, so the stubs are
// in place before BaseBot resolves these aliases.
import { barrelStubs } from '../../fixtures/handler-barrel-stubs';

vi.mock('@cmd', () => barrelStubs.cmd);
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);

import { ClientEventBridge } from '../../../src/bot/client-event-bridge';
import { GuildDbConnector } from '../../../src/bot/guild-db-connector';
import { BaseBot, type Config } from '../../../src/bot/index';
import { TOKENS } from '../../../src/bot/tokens';
import type { Repos } from '../../../src/persistence/repositories';
import { ServiceReadiness } from '../../../src/bot/service-readiness';
import { testEnv } from './fixtures';
import { buildFakeClient } from '../../fixtures/discord/client-builder';

/** Build a minimal Discord.js Client fake usable by BaseBot.run(). */
interface RunFakeClient {
  readonly client: Client;
  readonly listeners: Map<string, Array<(...args: unknown[]) => unknown>>;
  /** Captured calls to `client.login`. */
  readonly logins: string[];
  /** Trigger a stored listener by event name. */
  fire(event: string, ...args: unknown[]): Promise<void>;
}

const buildRunFakeClient = (
  init: { guilds?: ReadonlyArray<{ id: string; name: string }> } = {},
): RunFakeClient => {
  const guildCache = new Map<string, unknown>();
  for (const g of init.guilds ?? []) {
    guildCache.set(g.id, {
      id: g.id,
      name: g.name,
      members: { cache: new Map([['bot-1', { displayName: 'Botty' }]]) },
      roles: { cache: new Map() },
    });
  }
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const logins: string[] = [];
  const fakeUser = { id: 'bot-1', username: 'Botty' };
  const append = (event: string, fn: (...args: unknown[]) => unknown): void => {
    const arr = listeners.get(event) ?? [];
    arr.push(fn);
    listeners.set(event, arr);
  };
  const client = buildFakeClient({
    user: fakeUser,
    isReady: () => true,
    guilds: { cache: guildCache },
    channels: { cache: new Map() },
    application: { commands: { set: vi.fn(async () => []) } },
    login: async (token: string) => {
      logins.push(token);
      return token;
    },
    destroy: () => {},
    on: (event: string, fn: (...args: unknown[]) => unknown) => {
      append(event, fn);
      return client;
    },
    once: (event: string, fn: (...args: unknown[]) => unknown) => {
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
  });
  return {
    client,
    listeners,
    logins,
    async fire(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        await fn(...args);
      }
    },
  };
};

class MinimalBot extends BaseBot<Config> {}

describe('BaseBot.run() — contract baseline', () => {
  it('boots without throwing and exposes logger / translator / container / host', async () => {
    const fake = buildRunFakeClient({ guilds: [{ id: 'g-1', name: 'Guild One' }] });
    const bot = new MinimalBot(
      fake.client,
      testEnv({ TOKEN: 'fake-token', CLIENT_ID: 'bot-1' }),
      {},
    );

    await bot.run();
    // ClientReady is the gate for guildInfo / commandHandlers — fire it.
    await fake.fire(Events.ClientReady);

    expect(bot.logger).toBeDefined();
    expect(bot.translator).toBeDefined();
    expect(bot.container).toBeDefined();
    expect(fake.logins).toEqual(['fake-token']);
    expect(bot.getGuildInfo('g-1')).toBeDefined();
    await bot.shutdown();
  });

  it('binds the translator in run(), failing fast before it', async () => {
    const fake = buildRunFakeClient();
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});
    expect(() => bot.t('replies:help.stale')).toThrow('BaseBot.translator was read before run()');

    await bot.run();

    expect(bot.t('replies:help.stale')).not.toBe('replies:help.stale');
    await bot.shutdown();
  });

  it('answers a missing key with the key itself and warns once per key', async () => {
    const fake = buildRunFakeClient();
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});
    await bot.run();
    const warn = vi.spyOn(bot.logger!, 'warn');

    expect(bot.t('replies:does_not.exist')).toBe('replies:does_not.exist');
    expect(bot.t('replies:does_not.exist', { count: 2 })).toBe('replies:does_not.exist');
    expect(bot.translator.t('errors:also.missing')).toBe('errors:also.missing');

    expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
      { key: 'replies:does_not.exist', locale: 'zh-TW' },
      { key: 'errors:also.missing', locale: 'zh-TW' },
    ]);
    await bot.shutdown();
  });

  it('installs raw listeners for the interaction-class events BaseBot owns', async () => {
    const fake = buildRunFakeClient();
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});

    await bot.run();

    // ClientEventBridge installs raw listeners only for the
    // events BaseBot actually owns (interaction / guildCreate fallback).
    // Pure-plugin events (messageCreate / messageUpdate / messageDelete /
    // guildMemberUpdate / reactions) attach only when a plugin
    // subscribes; the MinimalBot here registers no plugin.
    for (const event of [Events.InteractionCreate, Events.GuildCreate]) {
      expect(fake.listeners.get(event)?.length ?? 0).toBeGreaterThanOrEqual(1);
    }
    for (const event of [Events.MessageReactionAdd, Events.MessageReactionRemove]) {
      expect(fake.listeners.get(event)?.length ?? 0).toBe(0);
    }
    await bot.shutdown();
  });

  it('invokes the optional ClientReady callback exactly once', async () => {
    const fake = buildRunFakeClient({ guilds: [{ id: 'g-1', name: 'G' }] });
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});

    const cb = vi.fn(async () => {});
    await bot.run(cb);
    await fake.fire(Events.ClientReady);

    expect(cb).toHaveBeenCalledTimes(1);
    await bot.shutdown();
  });

  it('holds events until the ready phase has registered handlers', async () => {
    const fake = buildRunFakeClient({ guilds: [{ id: 'g-1', name: 'G' }] });
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});
    const release = vi.spyOn(ClientEventBridge.prototype, 'releaseStartupEvents');
    const cb = vi.fn(async () => {
      expect(release).toHaveBeenCalledTimes(1);
    });

    await bot.run(cb);
    expect(release).not.toHaveBeenCalled();
    await fake.fire(Events.ClientReady);

    expect(cb).toHaveBeenCalledTimes(1);
    release.mockRestore();
    await bot.shutdown();
  });

  it('releases held events when the ready phase fails', async () => {
    const fake = buildRunFakeClient({ guilds: [{ id: 'g-1', name: 'G' }] });
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});
    const release = vi.spyOn(ClientEventBridge.prototype, 'releaseStartupEvents');
    const connectAll = vi
      .spyOn(GuildDbConnector.prototype, 'connectAll')
      .mockRejectedValue(new Error('mongo down'));

    await bot.run();
    await fake.fire(Events.ClientReady);

    expect(release).toHaveBeenCalledTimes(1);
    connectAll.mockRestore();
    release.mockRestore();
    await bot.shutdown();
  });

  it('opens the ready latch even when a startup phase throws', async () => {
    const fake = buildRunFakeClient();
    // A rejected login is the common startup failure (bad token).
    (fake.client as unknown as { login: () => Promise<string> }).login = async () => {
      throw new Error('An invalid token was provided.');
    };
    const bot = new MinimalBot(
      fake.client,
      testEnv({ TOKEN: 'bad-token', CLIENT_ID: 'bot-1' }),
      {},
    );

    await expect(bot.run()).rejects.toThrow();

    // The ClientReady listener is armed before login, so a ready event
    // that arrives after the failure must not block forever on the
    // latch — `fire` awaits the listener and would otherwise hang.
    await expect(fake.fire(Events.ClientReady)).resolves.toBeUndefined();
    await bot.shutdown();
  });

  it('shutdown() is safe to call after a successful run()', async () => {
    const fake = buildRunFakeClient();
    const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});
    await bot.run();
    await expect(bot.shutdown()).resolves.toBeUndefined();
  });

  it('binds the injected Env and runs database-free without a MONGO_URI', async () => {
    const fake = buildRunFakeClient();
    const env = testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' });
    const bot = new MinimalBot(fake.client, env, {});
    await bot.run();
    expect(bot.env).toBe(env);
    expect(bot.container.resolve(TOKENS.Env)).toBe(env);
    expect(bot.connectionManager).toBeUndefined();
    await bot.shutdown();
  });
});

it('does not start database recovery when shutdown overtakes clientReady', async () => {
  const fake = buildRunFakeClient();
  const bot = new MinimalBot(fake.client, testEnv({ TOKEN: 'tk', CLIENT_ID: 'bot-1' }), {});
  const startRecovery = vi.spyOn(GuildDbConnector.prototype, 'startRecovery');
  try {
    await bot.run(async () => {
      await bot.shutdown();
    });
    await fake.fire(Events.ClientReady);
    expect(startRecovery).not.toHaveBeenCalled();
  } finally {
    startRecovery.mockRestore();
    await bot.shutdown();
  }
});

describe('deployment startup readiness', () => {
  let directory: string;
  let marker: string;
  let bot: MinimalBot | undefined;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pleiades-ready-'));
    marker = join(directory, 'ready.json');
  });

  afterEach(async () => {
    await bot?.shutdown();
    bot = undefined;
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it('clears stale readiness, waits for Discord, and clears readiness on shutdown', async () => {
    writeFileSync(marker, '{"pid":1}');
    const fake = buildRunFakeClient();
    bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
    await bot.run();
    expect(existsSync(marker)).toBe(false);
    await fake.fire(Events.ClientReady);
    const content = JSON.parse(readFileSync(marker, 'utf8')) as Record<string, number>;
    expect(content.pid).toBe(process.pid);
    expect(content.readyAt).toBeGreaterThanOrEqual(content.startedAt!);
    expect(Object.keys(content).sort()).toEqual(['pid', 'readyAt', 'startedAt']);
    await bot.shutdown();
    expect(existsSync(marker)).toBe(false);
  });

  it('allows a database-free bot with joined guilds to become ready', async () => {
    const fake = buildRunFakeClient({ guilds: [{ id: 'g-1', name: 'G' }] });
    bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
    await bot.run();
    await fake.fire(Events.ClientReady);
    expect(existsSync(marker)).toBe(true);
  });

  it('withholds readiness until every guild database has recovered', async () => {
    const fake = buildRunFakeClient({ guilds: [{ id: 'g-1', name: 'G' }] });
    vi.spyOn(GuildDbConnector.prototype, 'connectAll').mockResolvedValue();
    vi.spyOn(GuildDbConnector.prototype, 'isDisabled').mockReturnValue(undefined);
    const recovery = vi
      .spyOn(GuildDbConnector.prototype, 'startRecovery')
      .mockImplementation(() => {});
    bot = new MinimalBot(
      fake.client,
      testEnv({ PLEIADES_READY_FILE: marker, MONGO_URI: 'mongodb://localhost:27017' }),
      {},
    );
    await bot.run();
    await fake.fire(Events.ClientReady);
    expect(existsSync(marker)).toBe(false);
    const [, attach, onRecovered] = recovery.mock.calls[0]!;
    attach('g-1', {} as Repos);
    await onRecovered('g-1');
    expect(existsSync(marker)).toBe(true);
  });

  it('withholds readiness when a plugin fails its ready hook', async () => {
    const fake = buildRunFakeClient();
    bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
    bot.use({
      id: 'broken',
      onReady: async () => {
        throw new Error('broken hook');
      },
    });
    await bot.run();
    await fake.fire(Events.ClientReady);
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps database recovery installed when the readiness marker cannot be written', async () => {
    const fake = buildRunFakeClient();
    const publish = vi.spyOn(ServiceReadiness.prototype, 'publish').mockImplementation(() => {
      throw new Error('Read-only runtime directory');
    });
    const recovery = vi.spyOn(GuildDbConnector.prototype, 'startRecovery');
    bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
    await bot.run();
    await fake.fire(Events.ClientReady);
    expect(publish).toHaveBeenCalledOnce();
    expect(recovery).toHaveBeenCalledOnce();
    expect(existsSync(marker)).toBe(false);
    publish.mockRestore();
    await fake.fire(Events.ShardResume);
    expect(existsSync(marker)).toBe(true);
  });

  it.each([Events.ShardReady, Events.ShardResume])(
    'publishes after %s restores Discord and removes retry listeners',
    async (event) => {
      const fake = buildRunFakeClient();
      const isReady = vi.spyOn(fake.client, 'isReady').mockReturnValue(false);
      bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
      await bot.run();
      await fake.fire(Events.ClientReady);
      expect(existsSync(marker)).toBe(false);
      const initialListeners = fake.listeners.get(event)?.length ?? 0;
      isReady.mockReturnValue(true);
      await fake.fire(event);
      expect(existsSync(marker)).toBe(true);
      expect(fake.listeners.get(event)?.length).toBe(initialListeners - 1);
    },
  );

  it('removes retry listeners before shutdown and ignores a pending reconnect callback', async () => {
    const fake = buildRunFakeClient();
    vi.spyOn(fake.client, 'isReady').mockReturnValue(false);
    bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
    await bot.run();
    await fake.fire(Events.ClientReady);
    const initialListeners = fake.listeners.get(Events.ShardResume)?.length ?? 0;
    const pending = fake.fire(Events.ShardResume);
    await bot.shutdown();
    await pending;
    expect(fake.listeners.get(Events.ShardResume)?.length).toBe(initialListeners - 1);
    expect(existsSync(marker)).toBe(false);
  });

  it('never publishes when shutdown overtakes startup', async () => {
    const fake = buildRunFakeClient();
    bot = new MinimalBot(fake.client, testEnv({ PLEIADES_READY_FILE: marker }), {});
    await bot.run(async () => {
      await bot?.shutdown();
    });
    await fake.fire(Events.ClientReady);
    expect(existsSync(marker)).toBe(false);
  });
});
