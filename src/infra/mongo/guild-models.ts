/**
 * Model registration for one guild database handle, shared by the
 * production connection manager and the integration-test adapter so both
 * build the same `GuildModels` map.
 */
import type { Connection } from 'mongoose';
import type { GuildId } from '../../core/ids';
import { SCHEMAS, type SchemaName } from '../../persistence/schemas';
import type { GuildModels } from '../../persistence/connection';

const isArchiveModel = (name: string): boolean =>
  name === 'Message' || name === 'Fetch' || name.startsWith('Archive');

/**
 * Register every schema on `connection`, reusing a model already registered
 * there: a database handle keeps its models for its lifetime, and registering
 * a name twice would throw `OverwriteModelError`.
 */
export const buildGuildModels = (connection: Connection): GuildModels => {
  // Each model's document type comes from `DocByName`; the loop sees only the union of schemas.
  const models: Partial<Record<SchemaName, unknown>> = {};
  for (const name of Object.keys(SCHEMAS) as SchemaName[]) {
    const existing = connection.models[name];
    if (existing !== undefined) {
      models[name] = existing;
      continue;
    }
    const schema = SCHEMAS[name].clone();
    // Archive schema maintenance belongs to the worker after ownership and
    // structural checks. Merely opening a reader must never mutate indexes.
    if (isArchiveModel(name)) {
      schema.set('autoCreate', false);
      schema.set('autoIndex', false);
    }
    models[name] = connection.model(name, schema);
  }
  return models as GuildModels;
};

/**
 * Run every non-archive model's index build, tolerating per-model rejections.
 *
 * Awaiting `m.init()` closes a startup race between the first write and
 * the auto-built unique indexes.
 *
 * Treating an init failure as fatal would be strictly worse for the
 * operator: a single permission gap or one collection with pre-existing
 * duplicates would block ALL DB commands across EVERY guild. So we
 * `allSettled`: we still await the build (race window stays closed
 * when permissions/data are OK), but rejections drop a stderr line
 * and the connection stays serving. Stderr keeps this layer free of
 * cross-imports into core/logger.
 */
export const initGuildModels = async (models: GuildModels, guildId: GuildId): Promise<void> => {
  await Promise.allSettled(
    Object.entries(models)
      .filter(([name]) => !isArchiveModel(name))
      .map(async ([name, model]) => {
        try {
          await model.init();
        } catch (err: unknown) {
          const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
          process.stderr.write(
            `[mongo] model.init() failed for ${name} on guild ${guildId}: ${reason}. ` +
              `Connection kept open; indexes may be missing.\n`,
          );
          throw err;
        }
      }),
  );
};
