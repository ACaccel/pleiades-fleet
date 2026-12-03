/**
 * Mongoose connection helpers for integration suites.
 *
 * Each test calls `withFreshConnection(async (conn) => { ... })`. Within one
 * test file every call shares one client and one database no other file
 * uses: the body gets a new connection object on that database (so models
 * register afresh), and every collection is emptied afterwards, keeping the
 * indexes. Building the 40-odd model indexes once per file instead of once
 * per test is what keeps the integration project fast; unique per-file
 * database names keep parallel forks apart. The database is dropped when the
 * file finishes.
 *
 * A nested call (a second guild inside a test) gets a database of its own,
 * as does a test using `withIsolatedConnection` because it needs a pristine
 * database (collection listings, storage sizes) or closes its connection.
 */
import { randomBytes, randomInt } from 'node:crypto';

import mongoose, { type Connection } from 'mongoose';
import { afterAll } from 'vitest';

const requireMongoUri = (): string => {
  const uri = process.env.INTEGRATION_MONGO_URI;
  if (uri === undefined || uri.length === 0) {
    throw new Error(
      'Integration helper: INTEGRATION_MONGO_URI is not set. ' +
        'Did vitest globalSetup at test/integration/setup.ts run?',
    );
  }
  return uri;
};

/**
 * The memory-server URI without its database path, the base on which
 * `MongoConnectionManager` selects each guild's database.
 */
export const integrationMongoBaseUri = (): string => requireMongoUri().replace(/[^/]*$/, '');

/** A database name no other test uses (well under Mongo's 63-byte limit). */
const uniqueDbName = (): string => `it_${randomBytes(8).toString('hex')}`;

/**
 * A digit-only guild id no other test uses. `MongoConnectionManager`
 * names each guild's database after its id, so tests that drive the
 * production manager need unique ids for the same isolation
 * `withFreshConnection` gives everyone else.
 */
export const uniqueGuildId = (): string =>
  `9${Array.from({ length: 17 }, () => randomInt(10)).join('')}`;

let shared: Promise<Connection> | undefined;

const sharedConnection = (): Promise<Connection> => {
  shared ??= mongoose.createConnection(requireMongoUri(), { dbName: uniqueDbName() }).asPromise();
  return shared;
};

afterAll(async () => {
  if (shared === undefined) return;
  const connection = await shared;
  shared = undefined;
  await connection.dropDatabase();
  await connection.close();
});

/** Empty every collection, keeping collections and their indexes. */
const clearCollections = async (connection: Connection): Promise<void> => {
  const collections = await connection.db!.listCollections({ type: 'collection' }).toArray();
  await Promise.all(
    collections
      .filter(({ name }) => !name.startsWith('system.'))
      .map(({ name }) => connection.db!.collection(name).deleteMany({})),
  );
};

/** Whether a test body currently holds the shared database. */
let sharedInUse = false;

export const withFreshConnection = async <T>(
  body: (connection: Connection) => Promise<T>,
): Promise<T> => {
  // A nested or concurrent call stands for another guild: it needs its own database.
  if (sharedInUse) return withIsolatedConnection(body);
  sharedInUse = true;
  try {
    const base = await sharedConnection();
    try {
      return await body(base.useDb(base.name, { useCache: false }));
    } finally {
      await clearCollections(base);
    }
  } finally {
    sharedInUse = false;
  }
};

/** A connection to a database of its own, dropped and closed afterwards. */
export const withIsolatedConnection = async <T>(
  body: (connection: Connection) => Promise<T>,
): Promise<T> => {
  const connection = await mongoose
    .createConnection(requireMongoUri(), { dbName: uniqueDbName() })
    .asPromise();
  try {
    return await body(connection);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
};

/**
 * Build something (typically a repository) on a live connection, then
 * close that connection before handing the result back. Calls on the
 * result fail inside the driver rather than in mongoose's casting
 * layer, which is the only way to exercise the real `DatabaseError`
 * classification path.
 */
export const withClosedConnection = <T>(
  build: (connection: Connection) => Promise<T>,
): Promise<T> => withIsolatedConnection(build);
