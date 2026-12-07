/**
 * `BotPresenceRepo` — the bot presence registry in the usage hub guild's
 * database. Built per call site from the hub's connection, not through
 * `buildRepos`, because the hub is one fixed guild.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';

/** What one bot publishes about itself. */
export interface BotPresence {
  /** Discord client id. */
  readonly bot: string;
  /** Personality key (`nijika`, `tomori`, ...); absent in entries from older releases. */
  readonly key?: string;
  /** Discord username at the time of the write. */
  readonly name: string;
  readonly guilds: readonly { readonly id: string; readonly name: string }[];
  /** Whether the bot writes file logs under the shared `LOG_DIR`. */
  readonly logDirAvailable: boolean;
  /** Whether the bot records usage (`usage.enabled`). */
  readonly usageEnabled: boolean;
  readonly updatedAt: Date;
}

export interface BotPresenceRepo {
  /** Replace the bot's entry. */
  save(presence: BotPresence): Promise<Result<void, DatabaseError>>;
  /** Every bot's entry, by bot id. */
  list(): Promise<Result<readonly BotPresence[], DatabaseError>>;
}

export class MongoBotPresenceRepo implements BotPresenceRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async save(presence: BotPresence): Promise<Result<void, DatabaseError>> {
    return dbResult('MongoBotPresenceRepo.save', async () => {
      await this.conn.models.BotPresence.replaceOne(
        { bot: presence.bot },
        { ...presence, guilds: presence.guilds.map(({ id, name }) => ({ id, name })) },
        { upsert: true },
      ).exec();
      return undefined;
    });
  }

  public async list(): Promise<Result<readonly BotPresence[], DatabaseError>> {
    return dbResult('MongoBotPresenceRepo.list', async () => {
      const docs = await this.conn.models.BotPresence.find({}).sort({ bot: 1 }).lean().exec();
      return docs.map((doc) => ({
        bot: doc.bot,
        ...(typeof doc.key === 'string' ? { key: doc.key } : {}),
        name: doc.name,
        guilds: doc.guilds.map(({ id, name }) => ({ id, name })),
        logDirAvailable: doc.logDirAvailable,
        usageEnabled: doc.usageEnabled,
        updatedAt: doc.updatedAt,
      }));
    });
  }
}
