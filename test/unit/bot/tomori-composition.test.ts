/**
 * Composition test for the Tomori personality.
 *
 * Tomori must register the full interactive plugin set — crucially
 * `guild-events`, which is what subscribes to `messageUpdate` /
 * `messageDelete` / `guildMemberUpdate` / `guildCreate`. A drift where
 * that registration is dropped silently disables all message-event
 * logging (the ClientEventBridge only wires Discord events a plugin
 * subscribes to), and nothing else in the suite would catch it. This
 * test pins the contract by spying on `BaseBot.prototype.use` and
 * asserting the registered plugin ids.
 */
/* eslint-disable import-x/first */
import { describe, expect, it, vi } from 'vitest';
import type { Client } from 'discord.js';
import { ActivityType, Events } from 'discord.js';

import { buildInertClient } from '../../fixtures/discord/client-builder';
import { barrelStubs } from '../../fixtures/handler-barrel-stubs';

vi.mock('@cmd', () => barrelStubs.cmd);
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);

import { BaseBot, type Config } from '../../../src/bot/index';
import { echoTranslator } from '../../fixtures/runtime';
import { Tomori } from '../../../src/bot/tomori/tomori';
import type { Plugin } from '../../../src/core/plugin';
import { testEnv } from './fixtures';

const collectRegisteredPluginIds = (): string[] => {
  const ids: string[] = [];
  const useSpy = vi.spyOn(BaseBot.prototype, 'use').mockImplementation(function (
    this: BaseBot,
    plugin: Plugin,
  ) {
    ids.push(plugin.id);
    return this;
  });
  try {
    new Tomori(buildInertClient(), testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
      commands: [],
    } satisfies Config);
  } finally {
    useSpy.mockRestore();
  }
  return ids;
};

describe('Tomori composition', () => {
  it('refuses the nijika-only db command', () => {
    expect(
      () =>
        new Tomori(buildInertClient(), testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
          commands: ['db'],
        } satisfies Config),
    ).toThrow(/available only on nijika/);
  });

  it('registers the full interactive plugin set including guild-events', () => {
    const ids = collectRegisteredPluginIds();
    expect(new Set(ids)).toEqual(
      new Set([
        'usage',
        'auto-reply',
        'guild-events',
        'reply-withdrawal',
        'social-link-preview',
        'giveaway',
        'moderation-vote',
        'announcement',
        'temp-role',
        'bug-report',
        'activity',
        'social-feed',
        'earthquake',
        'profile-rotation',
      ]),
    );
  });

  it('registers guild-events so message edit/delete events are logged', () => {
    // The reported bug: without this plugin the bot never subscribes to
    // messageUpdate / messageDelete, so no audit log is produced.
    expect(collectRegisteredPluginIds()).toContain('guild-events');
  });
  it('shares configured feed platforms with commands and keeps earthquake capabilities operator-controlled', () => {
    const bot = new Tomori(
      buildInertClient(),
      testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }),
      {
        commands: ['feed'],
        social_feed: { enabled: true, platforms: { x: {} } },
      },
      { cwaApiKey: 'test-cwa-key' },
    );
    expect(bot.feedPlatformRegistry?.get('x')?.id).toBe('x');
    expect(bot.guildSettings?.capabilities.earthquake).toEqual({ alerts: false, reports: true });
  });
  it('validates the early-warning key and threshold at composition time', () => {
    expect(
      () =>
        new Tomori(
          buildInertClient(),
          testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }),
          {},
          { alertPort: 4001 },
        ),
    ).toThrow(/needs a key/);
    expect(
      () =>
        new Tomori(buildInertClient(), testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
          // An invalid value the schema type rejects, to exercise the runtime check.
          earthquake_alert: { ping_min_local_intensity: '8' as never },
        }),
    ).toThrow(/Invalid earthquake_alert/);
  });
});

describe('Tomori presence', () => {
  const PRESENCE_TEXT = 'presence-status';

  const fakeTranslator = (text: string): NonNullable<Tomori['translator']> => ({
    ...echoTranslator(),
    t: (key) => (key === 'replies:tomori.presence_text' ? text : ''),
  });

  const buildPresenceHarness = (
    options: { nullUser?: boolean } = {},
  ): {
    client: Client;
    fireReady: () => void;
    setPresence: ReturnType<typeof vi.fn>;
  } => {
    let readyHandler: (() => void) | undefined;
    const setPresence = vi.fn();
    const client = Object.assign(buildInertClient(), {
      user: options.nullUser ? null : { setPresence },
      once: (event: unknown, handler: () => void) => {
        if (event === Events.ClientReady) readyHandler = handler;
        return undefined;
      },
    });
    return { client, fireReady: () => readyHandler?.(), setPresence };
  };

  it('sets a Playing online presence from the translated key on ClientReady', () => {
    const { client, fireReady, setPresence } = buildPresenceHarness();
    const bot = new Tomori(client, testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
      commands: [],
    } satisfies Config);
    Object.defineProperty(bot, 'translator', { value: fakeTranslator(PRESENCE_TEXT) });

    fireReady();

    expect(setPresence).toHaveBeenCalledTimes(1);
    expect(setPresence).toHaveBeenCalledWith({
      status: 'online',
      activities: [{ name: PRESENCE_TEXT, type: ActivityType.Playing }],
    });
  });

  it('fails fast when ready fires before run() bound the translator', () => {
    const { client, fireReady, setPresence } = buildPresenceHarness();
    new Tomori(client, testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
      commands: [],
    } satisfies Config);

    expect(() => fireReady()).toThrow('BaseBot.translator was read before run()');
    expect(setPresence).not.toHaveBeenCalled();
  });

  it('skips presence when an attached translator yields empty text', () => {
    const { client, fireReady, setPresence } = buildPresenceHarness();
    const bot = new Tomori(client, testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
      commands: [],
    } satisfies Config);
    // The catalog entry resolves to '': no presence is set.
    Object.defineProperty(bot, 'translator', { value: fakeTranslator('') });

    fireReady();

    expect(setPresence).not.toHaveBeenCalled();
  });

  it('does not throw when the client user is not yet available', () => {
    const { client, fireReady, setPresence } = buildPresenceHarness({ nullUser: true });
    const bot = new Tomori(client, testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }), {
      commands: [],
    } satisfies Config);
    Object.defineProperty(bot, 'translator', { value: fakeTranslator(PRESENCE_TEXT) });

    // `client.user` is null (login not completed); the `?.` guard must make
    // the ready handler a no-op rather than throwing a TypeError.
    expect(() => fireReady()).not.toThrow();
    expect(setPresence).not.toHaveBeenCalled();
  });
});
