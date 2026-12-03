/**
 * Unit tests for BaseBot's `guildInfo` read accessors and the narrow
 * write seams (`registerGuildSlotInternal`, `updateBotName`, `attachRepos`).
 *
 * `guildInfo` is held as a private `Map` exposed through
 * `getGuildInfo`, `guildRegistry`, and `getRepos`, rather than a
 * public mutable `Record`. These tests assert the read /
 * write contract from the consumer side without reaching into BaseBot
 * internals.
 */
/* eslint-disable import-x/first */
import { describe, expect, it, vi } from 'vitest';
import type { Guild } from 'discord.js';

import { buildTextChannel } from '../../fixtures/discord/channel-builder';
import { buildInertClient } from '../../fixtures/discord/client-builder';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import { buildFakeJob } from '../../helpers/fake-job';
import { barrelStubs } from '../../fixtures/handler-barrel-stubs';

vi.mock('@cmd', () => barrelStubs.cmd);
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);

import { BaseBot, type Config, type GuildInfo } from '../../../src/bot/index';
import type { Repos } from '../../../src/persistence/repositories';
import { TOKENS } from '../../../src/bot/tokens';
import { archiveControlFactory } from '../../../src/application/archive/control';
import { buildArchiveRepos } from '../../../src/persistence/repositories/archive-repos';
import { testEnv } from './fixtures';

const fakeGuild = (id: string): Guild => buildGuild({ id, name: `Guild ${id}` });

const fakeRepos = (): Repos => ({}) as unknown as Repos;

/**
 * Test-only subclass that re-exposes BaseBot's TS-private `attachRepos`
 * so the test can exercise the repos-attachment seam without spinning
 * up the full `GuildDbConnector` collaborator.
 */
class TestBot extends BaseBot<Config> {
  public exposeAttachRepos(guildId: string, repos: Repos): void {
    // `attachRepos` is TS-private; accessing it through bracket notation
    // keeps the test honest about its testing-seam status.
    (this as unknown as { attachRepos: (g: string, r: Repos) => void }).attachRepos(guildId, repos);
  }
}

const buildBot = (): TestBot =>
  new TestBot(
    buildInertClient(),
    testEnv({ TOKEN: 'token', CLIENT_ID: 'bot-client' }),
    {} satisfies Config,
  );

describe('BaseBot guildInfo accessors', () => {
  it('getGuildInfo returns undefined for an unregistered guild', () => {
    const bot = buildBot();
    expect(bot.getGuildInfo('missing')).toBeUndefined();
  });

  it('getGuildInfo returns the stored info after registerGuildSlotInternal', () => {
    const bot = buildBot();
    const info: GuildInfo = { bot_name: 'Nijika', guild: fakeGuild('g-1') };
    bot.registerGuildSlotInternal('g-1', info);

    const got = bot.getGuildInfo('g-1');
    expect(got).toBeDefined();
    expect(got?.bot_name).toBe('Nijika');
    expect(got?.guild.id).toBe('g-1');
  });

  it('guildRegistry lists every registered guild, including later inserts', () => {
    const bot = buildBot();
    expect(bot.guildRegistry.listGuildIds()).toEqual([]);

    bot.registerGuildSlotInternal('g-1', { bot_name: 'A', guild: fakeGuild('g-1') });
    bot.registerGuildSlotInternal('g-2', { bot_name: 'B', guild: fakeGuild('g-2') });

    expect([...bot.guildRegistry.listGuildIds()].sort()).toEqual(['g-1', 'g-2']);
  });

  it('always resolves the permission rank policy built at construction', () => {
    expect(buildBot().permissionRankPolicy).toBeDefined();
  });

  it('getRepos returns undefined before attachRepos and the repos after', () => {
    const bot = buildBot();
    bot.registerGuildSlotInternal('g-1', { bot_name: 'A', guild: fakeGuild('g-1') });

    expect(bot.getRepos('g-1')).toBeUndefined();

    const repos = fakeRepos();
    bot.exposeAttachRepos('g-1', repos);

    expect(bot.getRepos('g-1')).toBe(repos);
    // The slot is preserved; only `repos` is filled in.
    expect(bot.getGuildInfo('g-1')?.bot_name).toBe('A');
  });

  it('attachRepos is a no-op when the guild has not been registered', () => {
    const bot = buildBot();
    bot.exposeAttachRepos('never-registered', fakeRepos());
    expect(bot.getGuildInfo('never-registered')).toBeUndefined();
    expect(bot.getRepos('never-registered')).toBeUndefined();
  });

  it('updateBotName replaces only the bot_name field of the slot', () => {
    const bot = buildBot();
    const guild = fakeGuild('g-1');
    bot.registerGuildSlotInternal('g-1', { bot_name: 'Original', guild });

    bot.updateBotName('g-1', 'Renamed');

    const slot = bot.getGuildInfo('g-1');
    expect(slot?.bot_name).toBe('Renamed');
    expect(slot?.guild).toBe(guild);
  });

  it('updateBotName is a no-op when the guild has not been registered', () => {
    const bot = buildBot();
    bot.updateBotName('missing', 'irrelevant');
    expect(bot.getGuildInfo('missing')).toBeUndefined();
  });
});

/**
 * The accessors the handler-side `BaseBot` bridges read. Each must
 * hand back the very object the container binds under the matching
 * token, because that identity is what keeps a plugin's own
 * `ctx.resolve` path and its handler path pointed at one instance.
 */
describe('BaseBot container-backed accessors', () => {
  it('guildRegistry is the object bound under TOKENS.GuildRegistry', () => {
    const bot = buildBot();
    expect(bot.guildRegistry).toBe(bot.container.resolve(TOKENS.GuildRegistry));
  });

  it('guildRegistry reads through to the live guild slots', () => {
    const bot = buildBot();
    const channel = buildTextChannel({ id: 'c-1' });
    bot.registerGuildSlotInternal('g-1', {
      bot_name: 'A',
      guild: fakeGuild('g-1'),
      channels: { event: channel },
    });

    // Registered after the registry was built, so a stale snapshot fails here.
    expect(bot.guildRegistry.listGuildIds()).toEqual(['g-1']);
    expect(bot.guildRegistry.getChannel('g-1', 'event')).toBe(channel);
  });

  it('jobMap is the same map plugins resolve under TOKENS.JobMap', () => {
    const bot = buildBot();
    expect(bot.jobMap).toBe(bot.container.resolve(TOKENS.JobMap));

    bot.jobMap.set('job-1', buildFakeJob());
    expect(bot.container.resolve(TOKENS.JobMap).get('job-1')).toBeDefined();
  });

  it('archiveControlFactory is unbound until a composition root registers it', () => {
    const bot = buildBot();
    expect(bot.archiveControlFactory).toBeUndefined();
    const factory = archiveControlFactory(buildArchiveRepos);
    bot.container.registerSingleton(TOKENS.ArchiveControlFactory, () => factory);
    expect(bot.archiveControlFactory).toBe(factory);
  });

  it('requireLogger throws before run() binds the logger', () => {
    const bot = buildBot();
    expect(bot.logger).toBeUndefined();
    expect(() => bot.requireLogger()).toThrow(TypeError);
  });

  it('requireLogger returns the bound logger once it exists', () => {
    const bot = buildBot();
    const logger = bot.container.resolve(TOKENS.Logger);
    (bot as unknown as { logger: unknown }).logger = logger;

    expect(bot.requireLogger()).toBe(logger);
  });
});

describe('BaseBot guildInfo channel slots from guild settings', () => {
  const withSettings = (
    bot: TestBot,
    channels: Partial<Record<'debug' | 'event' | 'giveaway', string | null>> | undefined,
  ): void => {
    bot.container.registerSingleton(
      TOKENS.GuildSettings,
      () =>
        ({
          get: () => (channels === undefined ? undefined : { settings: { channels } }),
        }) as never,
    );
  };

  it('returns the registered info untouched without settings or for an unknown guild', () => {
    const bot = buildBot();
    const info: GuildInfo = { bot_name: 'A', guild: fakeGuild('g-1') };
    bot.registerGuildSlotInternal('g-1', info);
    expect(bot.getGuildInfo('g-1')).toBe(info);
    withSettings(bot, { debug: 'c-1' });
    expect(bot.getGuildInfo('missing')).toBeUndefined();
  });

  it('uses the channels the settings choose and ignores the deploy-time ones', () => {
    const bot = buildBot();
    const configured = buildTextChannel({ id: 'configured' });
    const chosen = buildTextChannel({ id: 'chosen' });
    const guild = buildGuild({ id: 'g-1', channels: [chosen, configured] });
    Object.assign(chosen, { guildId: 'g-1' });
    bot.registerGuildSlotInternal('g-1', {
      bot_name: 'A',
      guild,
      channels: { debug: configured, event: configured },
    });
    withSettings(bot, { debug: 'chosen', event: null, giveaway: undefined });
    const info = bot.getGuildInfo('g-1');
    expect(info?.channels).toEqual({ debug: chosen });
  });

  it('drops a chosen channel that is missing or belongs to another server', () => {
    const bot = buildBot();
    const foreign = buildTextChannel({ id: 'foreign' });
    Object.assign(foreign, { guildId: 'other-guild' });
    const guild = buildGuild({ id: 'g-1', channels: [foreign] });
    bot.registerGuildSlotInternal('g-1', { bot_name: 'A', guild });
    withSettings(bot, { debug: 'foreign', event: 'gone', giveaway: 'gone' });
    expect(bot.getGuildInfo('g-1')?.channels).toEqual({});
  });

  it('shows no channels when the settings of the guild are not loaded', () => {
    const bot = buildBot();
    const channel = buildTextChannel({ id: 'configured' });
    bot.registerGuildSlotInternal('g-1', {
      bot_name: 'A',
      guild: fakeGuild('g-1'),
      channels: { debug: channel },
    });
    withSettings(bot, undefined);
    expect(bot.getGuildInfo('g-1')?.channels).toEqual({});
  });
});
