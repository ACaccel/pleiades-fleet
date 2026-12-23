import type { DatabaseError } from '../../core/errors/external-service-error';
import {
  normalizeGuildSettings,
  upgradeGuildSettings,
  GUILD_SETTINGS_SCHEMA_VERSION,
  UPGRADABLE_GUILD_SETTINGS_VERSIONS,
  type GuildSettings,
  type GuildSettingsAudit,
  type GuildSettingsSnapshot,
} from '../../core/guild-settings';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';

/** Audit entries kept per guild; each save drops the oldest beyond this. */
const AUDIT_TRAIL_ENTRIES = 50;

export interface GuildSettingsRepo {
  find(
    botId: string,
    guildId: string,
  ): Promise<Result<GuildSettingsSnapshot | undefined, DatabaseError>>;
  seed(snapshot: GuildSettingsSnapshot): Promise<Result<GuildSettingsSnapshot, DatabaseError>>;
  compareAndSwap(
    botId: string,
    guildId: string,
    expectedRevision: number,
    settings: GuildSettings,
    audit: GuildSettingsAudit,
  ): Promise<Result<GuildSettingsSnapshot | undefined, DatabaseError>>;
}

/** Why a stored record's schema version cannot be read by this release. */
const unsupportedVersion = (version: number | undefined): Error =>
  new Error(
    version !== undefined && version > GUILD_SETTINGS_SCHEMA_VERSION
      ? `Guild settings schema version ${String(version)} is newer than this release reads (${String(GUILD_SETTINGS_SCHEMA_VERSION)})`
      : `Guild settings schema version ${String(version)} is older than this release upgrades; ` +
          `restore a backup saved by a release that reads version ${String(GUILD_SETTINGS_SCHEMA_VERSION)}`,
  );
const snapshotFrom = (document: GuildSettingsSnapshot): GuildSettingsSnapshot => {
  if (document.schemaVersion !== GUILD_SETTINGS_SCHEMA_VERSION)
    throw unsupportedVersion(document.schemaVersion);
  return {
    schemaVersion: document.schemaVersion,
    updatedAt: document.updatedAt ?? 0,
    updatedBy: document.updatedBy ?? null,
    botId: document.botId,
    guildId: document.guildId,
    revision: document.revision,
    settings: normalizeGuildSettings(document.settings),
    audit: document.audit.map((entry) => ({
      operationId: entry.operationId,
      revision: entry.revision,
      userId: entry.userId,
      at: entry.at,
      paths: [...entry.paths],
    })),
    lastOperationId: document.lastOperationId,
  };
};
export class MongoGuildSettingsRepo implements GuildSettingsRepo {
  constructor(private readonly conn: GuildConnection) {}
  async find(
    botId: string,
    guildId: string,
  ): Promise<Result<GuildSettingsSnapshot | undefined, DatabaseError>> {
    return dbResult('MongoGuildSettingsRepo.find', () => this.loadLatest(botId, guildId));
  }

  async seed(
    snapshot: GuildSettingsSnapshot,
  ): Promise<Result<GuildSettingsSnapshot, DatabaseError>> {
    return dbResult('MongoGuildSettingsRepo.seed', async () => {
      const settings = normalizeGuildSettings(snapshot.settings);
      await this.conn.models.GuildSettings.init();
      try {
        const doc = await this.conn.models.GuildSettings.findOneAndUpdate(
          { botId: snapshot.botId, guildId: snapshot.guildId },
          {
            $setOnInsert: {
              ...snapshot,
              settings,
              schemaVersion: GUILD_SETTINGS_SCHEMA_VERSION,
              updatedAt: Date.now(),
              updatedBy: null,
            },
          },
          { upsert: true, returnDocument: 'after', runValidators: true },
        )
          .lean<GuildSettingsSnapshot>()
          .exec();
        if (!doc) throw new Error('Seed returned no document');
        return (await this.loadLatest(snapshot.botId, snapshot.guildId)) ?? snapshotFrom(doc);
      } catch (error: unknown) {
        if (!(error instanceof Error && 'code' in error && error.code === 11000)) throw error;
        const doc = await this.conn.models.GuildSettings.findOne({
          botId: snapshot.botId,
          guildId: snapshot.guildId,
        })
          .lean<GuildSettingsSnapshot>()
          .exec();
        if (!doc) throw error;
        return (await this.loadLatest(snapshot.botId, snapshot.guildId)) ?? snapshotFrom(doc);
      }
    });
  }
  async compareAndSwap(
    botId: string,
    guildId: string,
    expectedRevision: number,
    settings: GuildSettings,
    audit: GuildSettingsAudit,
  ): Promise<Result<GuildSettingsSnapshot | undefined, DatabaseError>> {
    return dbResult('MongoGuildSettingsRepo.compareAndSwap', async () => {
      const validated = normalizeGuildSettings(settings);
      await this.loadLatest(botId, guildId);
      if (audit.revision !== expectedRevision + 1) throw new Error('Invalid audit revision');
      const doc = await this.conn.models.GuildSettings.findOneAndUpdate(
        {
          botId,
          guildId,
          schemaVersion: GUILD_SETTINGS_SCHEMA_VERSION,
          revision: expectedRevision,
          'audit.operationId': { $ne: audit.operationId },
        },
        {
          $set: {
            settings: validated,
            lastOperationId: audit.operationId,
            updatedAt: audit.at,
            updatedBy: audit.userId,
          },
          $inc: { revision: 1 },
          $push: { audit: { $each: [audit], $slice: -AUDIT_TRAIL_ENTRIES } },
        },
        { returnDocument: 'after', runValidators: true },
      )
        .lean<GuildSettingsSnapshot>()
        .exec();
      return doc ? snapshotFrom(doc) : undefined;
    });
  }
  private async loadLatest(
    botId: string,
    guildId: string,
  ): Promise<GuildSettingsSnapshot | undefined> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const document = await this.conn.models.GuildSettings.findOne({ botId, guildId })
        .lean<GuildSettingsSnapshot>()
        .exec();
      if (!document) return undefined;
      if (document.schemaVersion === GUILD_SETTINGS_SCHEMA_VERSION) return snapshotFrom(document);
      if (!UPGRADABLE_GUILD_SETTINGS_VERSIONS.includes(document.schemaVersion ?? 0))
        throw unsupportedVersion(document.schemaVersion);
      const settings = upgradeGuildSettings(document.schemaVersion ?? 0, document.settings);
      try {
        const upgraded = await this.conn.models.GuildSettings.findOneAndUpdate(
          {
            botId,
            guildId,
            schemaVersion: document.schemaVersion,
            revision: document.revision,
            lastOperationId: document.lastOperationId,
          },
          { $set: { schemaVersion: GUILD_SETTINGS_SCHEMA_VERSION, settings } },
          { returnDocument: 'after', runValidators: true },
        )
          .lean<GuildSettingsSnapshot>()
          .exec();
        if (upgraded) return snapshotFrom(upgraded);
      } catch (error: unknown) {
        const latest = await this.conn.models.GuildSettings.findOne({ botId, guildId })
          .lean<GuildSettingsSnapshot>()
          .exec();
        if (latest?.schemaVersion === GUILD_SETTINGS_SCHEMA_VERSION) return snapshotFrom(latest);
        throw error;
      }
    }
    throw new Error('Guild settings upgrade conflicted repeatedly');
  }
}
