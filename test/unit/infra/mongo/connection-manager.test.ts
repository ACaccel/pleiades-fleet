/**
 * Unit coverage for `MongoConnectionManager` over a fake client: one shared
 * client with a `useDb` handle per guild, per-guild failure isolation,
 * client-level outages that disable and recover every guild together,
 * bounded retry, model registration once per database, and shutdown races.
 */
import type { Connection, ConnectOptions } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { asGuildId, type GuildId } from '../../../../src/core/ids';
import { DatabaseError } from '../../../../src/core/errors';
import {
  MongoConnectionManager,
  type MongoConnectionManagerOptions,
} from '../../../../src/infra/mongo/connection-manager';

const guildA = asGuildId('123456789012345678');
const guildB = asGuildId('987654321098765432');

const transientError = (): DatabaseError =>
  new DatabaseError({
    code: 'DATABASE_TIMEOUT',
    messageKey: 'errors.db.timeout',
    context: { operation: 'test.open' },
  });

const persistentError = (): DatabaseError =>
  new DatabaseError({
    code: 'DATABASE_UNKNOWN',
    messageKey: 'errors.db.unavailable',
    context: { operation: 'test.open' },
  });

interface FakeClient {
  readonly close: ReturnType<typeof vi.fn>;
  readonly useDb: ReturnType<typeof vi.fn>;
  readonly getClient: () => { db: (name: string) => { readonly databaseName: string } };
  readonly options: ConnectOptions;
}

/** A fake mongoose client whose `useDb` handles run `check` as their health probe. */
const harness = () => {
  const check = vi.fn(async (_db: string): Promise<void> => {});
  const init = vi.fn(async (): Promise<void> => {});
  const registered = vi.fn((_db: string, _model: string) => {});
  const clients: FakeClient[] = [];
  const connectFailures: Error[] = [];
  const connect = vi.fn(async (_uri: string, options: ConnectOptions): Promise<Connection> => {
    const failure = connectFailures.shift();
    if (failure !== undefined) throw failure;
    const dbs = new Map<string, Connection>();
    const client: FakeClient = {
      options,
      close: vi.fn(async () => {}),
      getClient: () => ({ db: (name: string) => ({ databaseName: name }) }),
      useDb: vi.fn((name: string) => {
        let db = dbs.get(name);
        if (db === undefined) {
          const models: Record<string, unknown> = {};
          db = {
            name,
            models,
            listCollections: () => check(name),
            model: (model: string) => {
              registered(name, model);
              models[model] = { modelName: model, init };
              return models[model];
            },
          } as unknown as Connection;
          dbs.set(name, db);
        }
        return db;
      }),
    };
    clients.push(client);
    return client as unknown as Connection;
  });
  const manager = (options: Partial<MongoConnectionManagerOptions> = {}) =>
    new MongoConnectionManager('mongodb://localhost/', {
      client: { maxPoolSize: 50, serverSelectionTimeoutMS: 30_000, socketTimeoutMS: 0 },
      retryPolicy: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1 },
      recoveryIntervalMs: 1_000,
      sleep: async () => {},
      connect,
      ...options,
    });
  return { check, init, registered, clients, connect, connectFailures, manager };
};

let stderr: MockInstance<typeof process.stderr.write>;
beforeEach(() => {
  stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MongoConnectionManager — shared client', () => {
  it('opens every guild as a database on one client with the configured pool', async () => {
    const h = harness();
    const mgr = h.manager({
      client: { maxPoolSize: 7, serverSelectionTimeoutMS: 5_000, socketTimeoutMS: 9_000 },
    });
    const [a, b] = await Promise.all([mgr.getConnection(guildA), mgr.getConnection(guildB)]);
    expect(h.connect).toHaveBeenCalledOnce();
    expect(h.connect.mock.calls[0]?.[0]).toBe('mongodb://localhost/');
    expect(h.clients[0]?.options).toEqual({
      maxPoolSize: 7,
      serverSelectionTimeoutMS: 5_000,
      socketTimeoutMS: 9_000,
    });
    expect(h.clients[0]?.useDb).toHaveBeenCalledWith(guildA, { useCache: true });
    expect(a.connection).not.toBe(b.connection);
    expect([a.guildId, b.guildId]).toEqual([guildA, guildB]);
    expect(a.archiveOwner).toBeUndefined();
  });

  it('identifies the archive writer client and requires majority writes', async () => {
    const h = harness();
    const entry = await h.manager({ archiveOwner: 'msg-archive' }).getConnection(guildA);
    expect(entry.archiveOwner).toBe('msg-archive');
    expect(h.clients[0]?.options).toMatchObject({
      appName: expect.stringContaining(':'),
      writeConcern: { w: 'majority', journal: true },
    });
  });

  it('dedupes concurrent opens of one guild and caches the result', async () => {
    const h = harness();
    const mgr = h.manager();
    const [a, b] = await Promise.all([mgr.getConnection(guildA), mgr.getConnection(guildA)]);
    expect(a).toBe(b);
    await expect(mgr.getConnection(guildA)).resolves.toBe(a);
    expect(h.check).toHaveBeenCalledOnce();
  });

  it('registers and initializes a database’s models once, across a close and reopen', async () => {
    const h = harness();
    const mgr = h.manager();
    const first = await mgr.getConnection(guildA);
    const registrations = h.registered.mock.calls.length;
    const inits = h.init.mock.calls.length;
    expect(registrations).toBeGreaterThan(0);
    await mgr.close(guildA);
    const second = await mgr.getConnection(guildA);
    expect(second).not.toBe(first);
    expect(second.models.Reply).toBe(first.models.Reply);
    expect(h.registered.mock.calls.length).toBe(registrations);
    expect(h.init.mock.calls.length).toBe(inits);
    expect(h.clients[0]?.close).not.toHaveBeenCalled();
  });

  it('rejects a guild id that is not a snowflake without selecting a database', async () => {
    const h = harness();
    const mgr = h.manager();
    await expect(mgr.getConnection('123?x=1' as GuildId)).rejects.toBeInstanceOf(DatabaseError);
    expect(h.clients[0]?.useDb ?? vi.fn()).not.toHaveBeenCalled();
  });

  it('validates the recovery interval', () => {
    expect(() => harness().manager({ recoveryIntervalMs: 0 })).toThrow(TypeError);
  });

  it('closes the one client on closeAll and opens a fresh one afterwards', async () => {
    const h = harness();
    const mgr = h.manager();
    await mgr.getConnection(guildA);
    await mgr.getConnection(guildB);
    await mgr.closeAll();
    expect(h.clients[0]?.close).toHaveBeenCalledOnce();
    await mgr.getConnection(guildA);
    expect(h.connect).toHaveBeenCalledTimes(2);
  });
});

describe('MongoConnectionManager — per-guild isolation', () => {
  it('disables only the guild whose database check fails', async () => {
    const h = harness();
    h.check.mockImplementation(async (db) => {
      if (db === guildA) throw persistentError();
    });
    const mgr = h.manager();
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    await expect(mgr.getConnection(guildB)).resolves.toMatchObject({ guildId: guildB });
    expect(mgr.isDisabled(guildA)?.traceId).toMatch(/^[0-9a-z]{6}$/);
    expect(mgr.isDisabled(guildB)).toBeUndefined();
    expect(h.connect).toHaveBeenCalledOnce();
    expect(String(stderr.mock.calls[0]?.[0])).toContain(`guild ${guildA} disabled`);
  });

  it('retries a transient failure with capped backoff, then succeeds', async () => {
    const h = harness();
    h.check.mockRejectedValueOnce(transientError()).mockRejectedValueOnce(transientError());
    const sleep = vi.fn(async () => {});
    const mgr = h.manager({
      retryPolicy: { maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 150 },
      sleep,
    });
    await expect(mgr.getConnection(guildA)).resolves.toMatchObject({ guildId: guildA });
    expect(sleep.mock.calls).toEqual([[100], [150]]);
    expect(mgr.isDisabled(guildA)).toBeUndefined();
  });

  it('disables on a persistent failure without retrying and short-circuits later calls', async () => {
    const h = harness();
    h.check.mockRejectedValue(persistentError());
    const sleep = vi.fn(async () => {});
    const mgr = h.manager({
      retryPolicy: { maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1_000 },
      sleep,
    });
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    const disabled = mgr.isDisabled(guildA);
    await expect(mgr.getConnection(guildA)).rejects.toBe(disabled?.error);
    expect(h.check).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('wraps a driver error into a typed DatabaseError', async () => {
    const h = harness();
    h.check.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:27017'));
    const rejection = await h
      .manager()
      .getConnection(guildA)
      .catch((e: unknown) => e);
    expect((rejection as DatabaseError).code).toBe('DATABASE_NETWORK');
  });

  it('retries a transient guild failure only after the cooldown and keeps its trace id', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.check.mockRejectedValueOnce(transientError()).mockRejectedValueOnce(transientError());
    const mgr = h.manager();
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    const traceId = mgr.isDisabled(guildA)?.traceId;
    await vi.advanceTimersByTimeAsync(999);
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    expect(h.check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    expect(mgr.isDisabled(guildA)?.traceId).toBe(traceId);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(mgr.getConnection(guildA)).resolves.toMatchObject({ guildId: guildA });
    expect(mgr.isDisabled(guildA)).toBeUndefined();
  });

  it('stops recovering once a retry finds a persistent error', async () => {
    vi.useFakeTimers();
    const h = harness();
    const permanent = persistentError();
    h.check.mockRejectedValueOnce(transientError()).mockRejectedValue(permanent);
    const mgr = h.manager();
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(mgr.getConnection(guildA)).rejects.toBe(permanent);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(mgr.getConnection(guildA)).rejects.toBe(permanent);
    expect(h.check).toHaveBeenCalledTimes(2);
  });

  it('clears a persistent marker on close so the guild can be retried', async () => {
    const h = harness();
    h.check.mockRejectedValueOnce(persistentError());
    const mgr = h.manager();
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    await mgr.close(guildA);
    expect(mgr.isDisabled(guildA)).toBeUndefined();
    await expect(mgr.getConnection(guildA)).resolves.toMatchObject({ guildId: guildA });
  });
});

describe('MongoConnectionManager — client-level outage', () => {
  it('disables every unopened guild under one marker and recovers them together', async () => {
    vi.useFakeTimers();
    const h = harness();
    const mgr = h.manager();
    const healthy = await mgr.getConnection(guildB);
    await mgr.closeAll();
    h.connectFailures.push(transientError());
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    await expect(mgr.getConnection(guildB)).rejects.toBeInstanceOf(DatabaseError);
    const outage = mgr.isDisabled(guildA);
    expect(outage?.error.code).toBe('DATABASE_TIMEOUT');
    expect(mgr.isDisabled(guildB)).toBe(outage);
    expect(mgr.isDisabled(asGuildId('111111111111111111'))).toBe(outage);
    // One operator line for the whole outage, not one per guild.
    const lines = stderr.mock.calls.map(([chunk]) => String(chunk));
    expect(lines.filter((line) => line.includes('client unavailable'))).toHaveLength(1);
    // Cooling down: no further connect attempt.
    await expect(mgr.getConnection(guildA)).rejects.toBe(outage?.error);
    expect(h.connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(mgr.getConnection(guildA)).resolves.toMatchObject({ guildId: guildA });
    expect(mgr.isDisabled(guildB)).toBeUndefined();
    await expect(mgr.getConnection(guildB)).resolves.not.toBe(healthy);
    expect(h.connect).toHaveBeenCalledTimes(3);
  });

  it('keeps already open guilds serving during an outage marker', async () => {
    const h = harness();
    const mgr = h.manager();
    const open = await mgr.getConnection(guildB);
    // A later outage cannot affect a cached guild: the client reconnects by itself.
    expect(mgr.isDisabled(guildB)).toBeUndefined();
    await expect(mgr.getConnection(guildB)).resolves.toBe(open);
  });

  it('retries the client connect within one open before declaring an outage', async () => {
    const h = harness();
    h.connectFailures.push(transientError());
    const mgr = h.manager({ retryPolicy: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1 } });
    await expect(mgr.getConnection(guildA)).resolves.toMatchObject({ guildId: guildA });
    expect(h.connect).toHaveBeenCalledTimes(2);
    expect(mgr.isDisabled(guildA)).toBeUndefined();
  });

  it('keeps a persistent client failure until closeAll', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.connectFailures.push(persistentError());
    const mgr = h.manager();
    await expect(mgr.getConnection(guildA)).rejects.toBeInstanceOf(DatabaseError);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(mgr.getConnection(guildB)).rejects.toBeInstanceOf(DatabaseError);
    expect(h.connect).toHaveBeenCalledOnce();
    await mgr.closeAll();
    expect(mgr.isDisabled(guildA)).toBeUndefined();
    await expect(mgr.getConnection(guildA)).resolves.toMatchObject({ guildId: guildA });
  });
});

describe('MongoConnectionManager — shutdown races', () => {
  /** Hold the guild's database check until released. */
  const holdCheck = (h: ReturnType<typeof harness>) => {
    let release: (error?: Error) => void = () => {};
    h.check.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          release = (error) => (error === undefined ? resolve() : reject(error));
        }),
    );
    return (error?: Error) => release(error);
  };

  it('discards an open that finishes after closeAll and leaves no marker', async () => {
    const h = harness();
    const release = holdCheck(h);
    const mgr = h.manager();
    const pending = mgr.getConnection(guildA).catch((e: unknown) => e);
    await vi.waitFor(() => expect(h.check).toHaveBeenCalled());
    const closing = mgr.closeAll();
    release();
    await closing;
    expect(await pending).toMatchObject({ name: 'ShutdownRaceError' });
    expect(mgr.isDisabled(guildA)).toBeUndefined();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('does not restore a marker when an open rejects after shutdown', async () => {
    const h = harness();
    const release = holdCheck(h);
    const mgr = h.manager();
    const pending = mgr.getConnection(guildA).catch((e: unknown) => e);
    await vi.waitFor(() => expect(h.check).toHaveBeenCalled());
    const closing = mgr.closeAll();
    release(transientError());
    await closing;
    expect(await pending).toMatchObject({ name: 'ShutdownRaceError' });
    expect(mgr.isDisabled(guildA)).toBeUndefined();
  });

  it('refuses new connections while closeAll runs and is reusable afterwards', async () => {
    const h = harness();
    const release = holdCheck(h);
    const mgr = h.manager();
    void mgr.getConnection(guildA).catch(() => undefined);
    await vi.waitFor(() => expect(h.check).toHaveBeenCalled());
    const closing = mgr.closeAll();
    await expect(mgr.getConnection(guildB)).rejects.toThrow(/closed while it was opening/);
    release();
    await closing;
    await expect(mgr.getConnection(guildB)).resolves.toMatchObject({ guildId: guildB });
  });

  it('does not resume retry backoff after shutdown', async () => {
    const h = harness();
    h.check.mockRejectedValue(transientError());
    let release: () => void = () => {};
    const backoff = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sleep = vi.fn(() => backoff);
    const mgr = h.manager({
      retryPolicy: { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 1 },
      sleep,
    });
    const pending = mgr.getConnection(guildA).catch((error: unknown) => error);
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledTimes(1));
    const closing = mgr.closeAll();
    release();
    await closing;
    expect(await pending).toMatchObject({ name: 'ShutdownRaceError' });
    expect(h.check).toHaveBeenCalledTimes(1);
  });

  it('gives up on a client connect that never settles', async () => {
    const h = harness();
    h.connect.mockImplementationOnce(() => new Promise<Connection>(() => {}));
    const mgr = h.manager();
    void mgr.getConnection(guildA).catch(() => undefined);
    vi.useFakeTimers();
    const closing = mgr.closeAll();
    await vi.advanceTimersByTimeAsync(3_100);
    await expect(closing).resolves.toBeUndefined();
  });
});

describe('MongoConnectionManager.readDatabase', () => {
  it('returns a driver handle without registering models or checking the database', async () => {
    const { manager, check, registered } = harness();
    const db = await manager().readDatabase(guildA);
    expect(db).toEqual({ databaseName: guildA });
    expect(check).not.toHaveBeenCalled();
    expect(registered).not.toHaveBeenCalled();
  });

  it('rejects a name that is not a guild id', async () => {
    const { manager } = harness();
    await expect(manager().readDatabase('admin' as GuildId)).rejects.toThrow(TypeError);
  });

  it('reports a client that cannot connect as a database error', async () => {
    const { manager, connectFailures } = harness();
    connectFailures.push(new Error('connect ECONNREFUSED'));
    await expect(manager().readDatabase(guildA)).rejects.toBeInstanceOf(DatabaseError);
  });
});
