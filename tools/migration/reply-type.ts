/**
 * One-off: give auto-replies stored before reply types existed their type.
 *
 * Random interjections used to be keyword entries whose input was the
 * literal `[*]`. This converts every such entry, in every guild database
 * the bot's MongoDB holds, to `type: 'random'` without an input. Other
 * entries already read as keyword entries and are left alone.
 *
 * Dry run by default; `--apply` writes. Rerunning finds nothing left to
 * convert. The URI comes from a bot `.env` file, as the bots read it:
 *
 *   node scripts/runtime.mjs exec ts-node tools/migration/reply-type.ts \
 *     --mongo-env /etc/pleiades/tomori.env [--apply]
 */
import { readFile } from 'node:fs/promises';
import { parseArgs, parseEnv } from 'node:util';

import { createConnection, type mongo } from 'mongoose';

/** The input that marked a random interjection before types existed. */
export const LEGACY_RANDOM_INPUT = '[*]';

/** Guild databases are named after the guild's snowflake. */
const GUILD_DATABASE = /^\d{17,20}$/u;

/** The guild databases among `names`, sorted. */
export const guildDatabaseNames = (names: readonly string[]): string[] =>
  names.filter((name) => GUILD_DATABASE.test(name)).sort();

/**
 * Convert one guild database's legacy random entries, or only count them
 * when `apply` is false. Returns how many entries were (or would be) converted.
 */
export const convertGuildReplies = async (db: mongo.Db, apply: boolean): Promise<number> => {
  const replies = db.collection('replies');
  const legacy = { input: LEGACY_RANDOM_INPUT };
  if (!apply) return replies.countDocuments(legacy);
  const result = await replies.updateMany(legacy, {
    $set: { type: 'random' },
    $unset: { input: '' },
  });
  return result.modifiedCount;
};

const mongoUriFrom = async (envFile: string): Promise<string> => {
  const uri = parseEnv(await readFile(envFile, 'utf8')).MONGO_URI;
  if (uri === undefined || !/^mongodb(\+srv)?:\/\//u.test(uri))
    throw new Error(`${envFile} has no mongodb:// MONGO_URI`);
  return uri;
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      'mongo-env': { type: 'string', default: 'src/bot/tomori/.env' },
      apply: { type: 'boolean', default: false },
    },
  });
  const connection = await createConnection(await mongoUriFrom(values['mongo-env'])).asPromise();
  try {
    const { databases } = await connection.listDatabases();
    let total = 0;
    for (const name of guildDatabaseNames(databases.map((database) => database.name))) {
      const db = connection.useDb(name, { useCache: false }).db;
      if (db === undefined) throw new Error(`Database ${name} is not open`);
      const count = await convertGuildReplies(db, values.apply);
      total += count;
      if (count > 0) process.stdout.write(`${name}: ${String(count)}\n`);
    }
    process.stdout.write(
      values.apply
        ? `Converted ${String(total)} entries to random replies.\n`
        : `Dry run: ${String(total)} entries would become random replies. Rerun with --apply.\n`,
    );
  } finally {
    await connection.close();
  }
};

if (require.main === module) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `Reply type migration failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
    );
    process.exitCode = 1;
  });
}
