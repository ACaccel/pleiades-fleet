/**
 * Builds `GuildInfo` records for a bot from the live Discord cache and the
 * bot's static config. Pure assembly: it opens no Mongo connections,
 * performs no Discord I/O beyond reading the local caches, and never sends a
 * message, so the build rules can change without touching BaseBot's
 * lifecycle code.
 */
import type { Channel, Client, Guild } from 'discord.js';

import type { Logger } from '../core/logger';

import type { Config, GuildInfo } from './index';
import { guildSummary } from './startup-summary';

export class GuildRegistrar {
  /**
   * @param client - the bot's Discord client; only the local guild /
   *   channel caches are read.
   * @param clientId - the bot's client snowflake; used to look up the
   *   bot's own member entry so `GuildInfo.bot_name` can carry the
   *   per-guild display name.
   * @param logger - structured logger; {@link registerAll} writes one
   *   info summary line and per-guild detail at debug level.
   */
  public constructor(
    private readonly client: Client,
    private readonly clientId: string,
    private readonly logger: Logger,
  ) {}

  /**
   * Build a `GuildInfo` for a single guild from the live cache and
   * the bot's static config. Best-effort: channel ids present
   * in `config` but missing from the live cache are silently omitted
   * from the returned record; handler code null-checks downstream.
   *
   * Does NOT throw — a malformed config or a missing cache entry
   * degrades the returned `GuildInfo` rather than aborting startup.
   */
  public register(guild: Guild, config: Config): GuildInfo {
    const guildConfig = config.guilds?.[guild.id];
    const channels = this.resolveChannels(guild, guildConfig?.channels);
    return {
      bot_name: guild.members.cache.get(this.clientId)?.displayName ?? '',
      guild,
      channels,
    };
  }

  /**
   * Iterate `client.guilds.cache` and produce the full keyed map.
   * Per-guild failures are logged but do not abort the fan-out — one
   * malformed config entry must not prevent other guilds from
   * registering.
   *
   * Logs one info line, `guilds: N (<id> <name>, ...)`, so a restart
   * costs one line however many guilds the bot is in; the numbered
   * per-guild lines are debug detail.
   */
  public registerAll(config: Config): Record<string, GuildInfo> {
    const result: Record<string, GuildInfo> = {};
    const registered: Guild[] = [];
    for (const guild of this.client.guilds.cache.values()) {
      try {
        result[guild.id] = this.register(guild, config);
        registered.push(guild);
        this.logger.debug(
          { guildId: guild.id },
          `guild ${registered.length}. ${guild.id} - ${guild.name}`,
        );
      } catch (err) {
        this.logger.warn({ guildId: guild.id, err }, 'guild registration failed; skipping it');
      }
    }
    this.logger.info({ guildCount: registered.length }, guildSummary(registered));
    return result;
  }

  /**
   * Translate a `name → channelId` config map into a `name → Channel`
   * map by reading the client's channel cache. Missing ids drop out
   * of the result.
   */
  private resolveChannels(
    guild: Guild,
    channelMap: Record<string, string> | undefined,
  ): Record<string, Channel> {
    const out: Record<string, Channel> = {};
    if (channelMap === undefined) return out;
    for (const [name, id] of Object.entries(channelMap)) {
      const channel = this.client.channels.cache.get(id);
      if (channel !== undefined && 'guildId' in channel && channel.guildId === guild.id) {
        out[name] = channel;
      }
    }
    return out;
  }
}
