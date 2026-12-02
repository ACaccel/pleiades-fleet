/**
 * In-memory guild settings repository with the revision compare-and-swap
 * and bounded audit of the MongoDB repository. `ambiguous` makes a write
 * land but report a database error; `readsFail` fails every read.
 */
import {
  cloneSettings,
  type GuildSettings,
  type GuildSettingsAudit,
  type GuildSettingsSnapshot,
} from '../../src/core/guild-settings';
import { err, ok } from '../../src/core/result';
import { databaseErrorFrom } from '../../src/persistence/error-translator';
import type { GuildSettingsRepo } from '../../src/persistence/repositories/guild-settings.repo';
import type { GuildSettingsMigrationDoc } from '../../src/persistence/schemas/guild-settings.schema';

export const databaseError = () =>
  databaseErrorFrom(new Error('Lost acknowledgement'), { operation: 'test' });
export class MemoryRepo implements GuildSettingsRepo {
  readonly documents = new Map<string, GuildSettingsSnapshot>();
  inventory: GuildSettingsMigrationDoc | undefined;
  ambiguous = false;
  readsFail = false;
  private key(bot: string, guild: string): string {
    return `${bot}:${guild}`;
  }
  async find(bot: string, guild: string) {
    return this.readsFail ? err(databaseError()) : ok(this.documents.get(this.key(bot, guild)));
  }
  async seed(snapshot: GuildSettingsSnapshot) {
    const key = this.key(snapshot.botId, snapshot.guildId);
    const existing = this.documents.get(key);
    if (!existing) this.documents.set(key, structuredClone(snapshot));
    return ok(this.documents.get(key)!);
  }
  async compareAndSwap(
    bot: string,
    guild: string,
    revision: number,
    settings: GuildSettings,
    audit: GuildSettingsAudit,
  ) {
    const key = this.key(bot, guild);
    const previous = this.documents.get(key);
    if (!previous || previous.revision !== revision) return ok(undefined);
    const next: GuildSettingsSnapshot = {
      ...previous,
      settings: cloneSettings(settings),
      revision: revision + 1,
      lastOperationId: audit.operationId,
      audit: [...previous.audit, audit].slice(-50),
    };
    this.documents.set(key, next);
    if (this.ambiguous) return err(databaseError());
    return ok(next);
  }
  async getMigration() {
    return ok(this.inventory);
  }
  async fixMigration(
    bot: string,
    guildIds: readonly string[],
  ): ReturnType<GuildSettingsRepo['fixMigration']> {
    this.inventory ??= { botId: bot, guildIds: [...guildIds], createdAt: 0 };
    return ok(this.inventory);
  }
}
