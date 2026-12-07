/**
 * Integration-test {@link ConnectionManager} over an externally managed
 * connection (the mongodb-memory-server database a suite owns).
 *
 * Every guild shares that one connection, which is how suites isolate
 * themselves with a unique database per test. Opening a guild creates every
 * collection and index, archive ones included: without it the first insert
 * races the index build and unique constraints silently do not enforce. The
 * adapter grants archive ownership because these databases are isolated.
 */
import type { Connection, mongo } from 'mongoose';

import type { GuildId } from '../../src/core/ids';
import type {
  ConnectionManager,
  DisabledGuildState,
  GuildConnection,
} from '../../src/infra/mongo/connection-manager';
import { buildGuildModels } from '../../src/infra/mongo/guild-models';

export class StaticConnectionManager implements ConnectionManager {
  private readonly cache = new Map<GuildId, Promise<GuildConnection>>();

  public constructor(private readonly underlying: Connection) {}

  public getConnection(guildId: GuildId): Promise<GuildConnection> {
    let entry = this.cache.get(guildId);
    if (entry === undefined) {
      entry = this.open(guildId);
      this.cache.set(guildId, entry);
      entry.catch(() => this.cache.delete(guildId));
    }
    return entry;
  }

  public isDisabled(_guildId: GuildId): DisabledGuildState | undefined {
    return undefined;
  }

  public async close(guildId: GuildId): Promise<void> {
    this.cache.delete(guildId);
  }

  public async closeAll(): Promise<void> {
    this.cache.clear();
  }

  /** The suite's own database, whichever guild is asked for. */
  public async readDatabase(_guildId: GuildId): Promise<mongo.Db> {
    return this.underlying.getClient().db(this.underlying.name);
  }

  private async open(guildId: GuildId): Promise<GuildConnection> {
    const models = buildGuildModels(this.underlying);
    await Promise.all(
      Object.values(models).map(async (model) => {
        await model.createCollection();
        await model.createIndexes();
      }),
    );
    return { guildId, archiveOwner: 'msg-archive', connection: this.underlying, models };
  }
}

/**
 * Builds a repository over the guild's connection: `repoBuilder(MongoXRepo,
 * guildId)` returns the `buildRepo(manager)` an integration suite calls once
 * per test.
 */
export const repoBuilder =
  <R>(Repo: new (conn: GuildConnection) => R, guildId: GuildId) =>
  async (manager: StaticConnectionManager): Promise<R> =>
    new Repo(await manager.getConnection(guildId));
