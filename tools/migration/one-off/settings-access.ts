/**
 * Shared plumbing of the one-off settings tools: the bot's environment and
 * raw access to its `/settings` document in one guild database.
 *
 * The tools edit the stored document directly with a revision
 * compare-and-swap and an audit entry, like a panel save, but without the
 * repository's read-time upgrade: a dry run must never write, and a tool
 * run before a deploy must not move a record to a schema version the
 * running release refuses.
 */
import { randomBytes } from 'node:crypto';

import mongoose, { type Model } from 'mongoose';

import { loadBotEnvFor } from '../../../src/bot/bot-files';
import type { BotName } from '../../../src/bot/config-schema';
import type { Env } from '../../../src/core/config';
import { guildSettingsSchema, type GuildSettingsDoc } from '../../../src/persistence/schemas';

/** The stored settings document fields the tools read. */
export interface StoredSettings {
  readonly schemaVersion: number;
  readonly revision: number;
  readonly lastOperationId: string;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface SettingsAccess {
  /** The bot's document in `guildId`, or `undefined` when it has none yet. */
  read(guildId: string): Promise<StoredSettings | undefined>;
  /**
   * Set `fields`, keyed by dotted leaf paths below `settings` (recorded as
   * the audit entry's paths), when the document is still at `expected`'s
   * revision; `false` means it changed meanwhile.
   */
  write(
    guildId: string,
    expected: StoredSettings,
    fields: Readonly<Record<string, unknown>>,
    operation: string,
  ): Promise<boolean>;
  close(): Promise<void>;
}

/** The bot's validated environment: its `.env` beside the bot, else the process. */
export const botEnv = (bot: BotName): Env => loadBotEnvFor(bot);

/** Open settings access for the bot whose `CLIENT_ID` is `botId`. */
export const openSettingsAccess = async (uri: string, botId: string): Promise<SettingsAccess> => {
  const connection = await mongoose.createConnection(uri).asPromise();
  // Only the settings model, and without index or collection creation: a
  // dry run must leave every database as it found it.
  const schema = guildSettingsSchema.clone().set('autoIndex', false).set('autoCreate', false);
  const models = (guildId: string): Model<GuildSettingsDoc> => {
    const database = connection.useDb(guildId, { useCache: true });
    return (
      (database.models.GuildSettings as Model<GuildSettingsDoc> | undefined) ??
      database.model<GuildSettingsDoc>('GuildSettings', schema)
    );
  };
  return {
    async read(guildId) {
      const document = await models(guildId).findOne({ botId, guildId }).lean().exec();
      if (!document) return undefined;
      return {
        schemaVersion: document.schemaVersion,
        revision: document.revision,
        lastOperationId: document.lastOperationId,
        settings: document.settings as unknown as Record<string, unknown>,
      };
    },
    async write(guildId, expected, fields, operation) {
      const at = Date.now();
      const operationId = `${operation}-${randomBytes(6).toString('hex')}`;
      const paths = Object.keys(fields);
      const updated = await models(guildId)
        .findOneAndUpdate(
          {
            botId,
            guildId,
            revision: expected.revision,
            lastOperationId: expected.lastOperationId,
          },
          {
            $set: {
              ...Object.fromEntries(paths.map((path) => [`settings.${path}`, fields[path]])),
              lastOperationId: operationId,
              updatedAt: at,
              updatedBy: botId,
            },
            $inc: { revision: 1 },
            $push: {
              audit: {
                $each: [{ operationId, revision: expected.revision + 1, userId: botId, at, paths }],
                $slice: -50,
              },
            },
          },
          { runValidators: true },
        )
        .lean()
        .exec();
      return updated !== null;
    },
    close: () => connection.close(),
  };
};

/** Write one report line to stdout. */
export const report = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
