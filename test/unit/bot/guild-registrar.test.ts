/**
 * Unit tests for {@link GuildRegistrar}, the collaborator BaseBot
 * composes for guild registration. Covers:
 * happy path, partial config tolerance, empty config, missing cache
 * lookup, `registerAll` fan-out, fan-out resilience to a per-guild
 * throw, and the "no Mongo / no Discord send" purity invariant.
 */
import type { Client, Guild, GuildBasedChannel } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { GuildRegistrar } from '../../../src/bot/guild-registrar';
import type { Config } from '../../../src/bot/index';
import { buildTextChannel } from '../../fixtures/discord/channel-builder';
import { buildInertClient } from '../../fixtures/discord/client-builder';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import { silentLogger, spyLogger } from '../../fixtures/runtime';

const silent = silentLogger();

/** A guild whose member cache holds the bot (`bot-1`) as `Botty`. */
const buildGuildWithBot = (id: string): Guild =>
  buildGuild({ id, members: [{ id: 'bot-1', displayName: 'Botty' }] });

const buildClient = (
  guilds: readonly Guild[],
  channels: readonly GuildBasedChannel[] = [],
): Client => {
  const client = buildInertClient();
  for (const g of guilds) client.guilds.cache.set(g.id, g);
  for (const c of channels) client.channels.cache.set(c.id, c);
  return client;
};

describe('GuildRegistrar.register', () => {
  it('populates channels when the config is complete', () => {
    const guild = buildGuild({
      id: 'g-1',
      members: [{ id: 'bot-1', displayName: 'Botty' }],
    });
    const channel = Object.assign(buildTextChannel({ id: 'c-logs', name: 'logs' }), {
      guildId: guild.id,
    });
    const client = buildClient([guild], [channel]);
    const config: Config = {
      guilds: {
        'g-1': {
          channels: { logs: 'c-logs' },
        },
      },
    };

    const registrar = new GuildRegistrar(client, 'bot-1', silent);
    const info = registrar.register(guild, config);

    expect(info.bot_name).toBe('Botty');
    expect(info.channels).toEqual({ logs: channel });
  });

  it('omits missing channels rather than throwing', () => {
    const guild = buildGuildWithBot('g-1');
    const client = buildClient([guild]);
    const config: Config = {
      guilds: { 'g-1': { channels: { logs: 'nonexistent' } } },
    };

    const registrar = new GuildRegistrar(client, 'bot-1', silent);
    expect(() => registrar.register(guild, config)).not.toThrow();
    const info = registrar.register(guild, config);
    expect(info.channels?.['logs']).toBeUndefined();
  });

  it('rejects configured channels belonging to another guild', () => {
    const guild = buildGuildWithBot('g-1');
    const foreign = Object.assign(buildTextChannel({ id: 'foreign' }), { guildId: 'g-2' });
    const registrar = new GuildRegistrar(buildClient([guild], [foreign]), 'bot-1', silent);
    expect(
      registrar.register(guild, { guilds: { 'g-1': { channels: { event: foreign.id } } } })
        .channels,
    ).toEqual({});
  });

  it('returns an empty channel map when the guild has no config entry', () => {
    const guild = buildGuildWithBot('g-1');
    const client = buildClient([guild]);
    const registrar = new GuildRegistrar(client, 'bot-1', silent);
    const info = registrar.register(guild, {});
    expect(info.channels).toEqual({});
  });

  it('tolerates a guild entry that omits channels entirely', () => {
    // The optional-channels contract: a `guilds.<id>` block may carry
    // no `channels`. The bot keeps every feature but has
    // nothing to send to channel-bound side effects (debug / event mirror).
    const guild = buildGuildWithBot('g-1');
    const client = buildClient([guild]);
    const config: Config = { guilds: { 'g-1': {} } };
    const registrar = new GuildRegistrar(client, 'bot-1', silent);
    expect(() => registrar.register(guild, config)).not.toThrow();
    const info = registrar.register(guild, config);
    expect(info.channels).toEqual({});
  });

  it('does not call client.guilds.fetch or send any Discord message', () => {
    const guild = buildGuildWithBot('g-1');
    const fetchSpy = vi.fn();
    const client = buildClient([guild]);
    Object.assign(client.guilds, { fetch: fetchSpy });
    const registrar = new GuildRegistrar(client, 'bot-1', silent);
    registrar.register(guild, {});
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('GuildRegistrar.registerAll', () => {
  it('produces one entry per guild in the cache', () => {
    const guilds = [buildGuildWithBot('g-1'), buildGuildWithBot('g-2'), buildGuildWithBot('g-3')];
    const client = buildClient(guilds);
    const registrar = new GuildRegistrar(client, 'bot-1', silent);

    const out = registrar.registerAll({});

    expect(Object.keys(out).sort()).toEqual(['g-1', 'g-2', 'g-3']);
  });

  it('logs one info summary naming every guild, with per-guild lines at debug level', () => {
    const guilds = [
      buildGuild({ id: 'g-1', name: 'Alpha', members: [{ id: 'bot-1', displayName: 'Botty' }] }),
      buildGuild({ id: 'g-2', name: 'Beta', members: [{ id: 'bot-1', displayName: 'Botty' }] }),
    ];
    const logger = spyLogger();
    new GuildRegistrar(buildClient(guilds), 'bot-1', logger).registerAll({});

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith({ guildCount: 2 }, 'guilds: 2 (g-1 Alpha, g-2 Beta)');
    expect(logger.debug).toHaveBeenCalledTimes(2);
  });

  it('continues iterating when one guild registration throws', () => {
    const goodA = buildGuildWithBot('g-1');
    const badGuild = {
      id: 'g-2',
      name: 'BadGuild',
      // `members.cache.get` throws to simulate a Discord SDK shape mismatch.
      members: {
        cache: {
          get: () => {
            throw new Error('cache exploded');
          },
        },
      },
      roles: { cache: new Map() },
    } as unknown as Guild;
    const goodB = buildGuildWithBot('g-3');
    const client = buildClient([goodA, badGuild, goodB]);
    const logger = spyLogger();
    const registrar = new GuildRegistrar(client, 'bot-1', logger);

    const out = registrar.registerAll({});

    expect(out['g-1']).toBeDefined();
    expect(out['g-2']).toBeUndefined();
    expect(out['g-3']).toBeDefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: 'g-2' }),
      'guild registration failed; skipping it',
    );
    expect(logger.info.mock.calls[0]?.[0]).toEqual({ guildCount: 2 });
  });
});
