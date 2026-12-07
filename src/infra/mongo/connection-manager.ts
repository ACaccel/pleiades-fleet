/**
 * MongoDB connection lifecycle for one bot process: ONE base client per
 * manager and one `useDb` handle per guild database on top of it, so every
 * guild shares a single bounded connection pool. Repositories receive a
 * {@link GuildConnection} via {@link ConnectionManager.getConnection} and
 * never call `mongoose.createConnection` themselves.
 *
 * Opening a guild connects the shared client (once), selects the guild's
 * database, runs a per-database operation check, then registers the models
 * (once per database). A failure is classified by the `persistence/` error
 * translator; transient failures (`DATABASE_TIMEOUT` / `DATABASE_NETWORK`)
 * are retried with bounded exponential backoff. What gets disabled depends on
 * where the failure happened:
 *
 * - The shared client could not connect: a client-level outage. Every guild
 *   without an open connection reports the same disabled marker, and all of
 *   them recover together once the client connects again.
 * - The client is up but one guild's database check failed: only that guild
 *   is disabled; the others keep working.
 *
 * Transient markers allow another bounded attempt after the recovery
 * cooldown; persistent ones stay until {@link ConnectionManager.close} /
 * {@link ConnectionManager.closeAll}. Each marker carries a `traceId` so the
 * user-facing `errors:db.guild_disabled` message correlates with the log.
 *
 * Managers are pooled per base URI and archive role
 * (`BaseBot.sharedConnectionManagers`), so bots sharing a URI share one
 * client and one disabled set: same database, same failure.
 */
import mongoose, { type Connection, type ConnectOptions, type mongo } from 'mongoose';
import { ARCHIVE_PROCESS_ID } from '../archive/owner';
import type { GuildId } from '../../core/ids';
import type { ArchiveOwner, GuildConnection, GuildModels } from '../../persistence/connection';
import { DatabaseError } from '../../core/errors/external-service-error';
import { databaseErrorFrom, isTransient } from '../../persistence/error-translator';
import { buildGuildModels, initGuildModels } from './guild-models';

export type { GuildConnection } from '../../persistence/connection';

/**
 * Disabled-guild marker. Returned by {@link ConnectionManager.isDisabled}
 * so the handler layer can render `errors:db.guild_disabled` with a
 * `traceId` that matches the structured log line written when the
 * guild was disabled.
 */
export interface DisabledGuildState {
  /** Stable id linking the user-facing message to the boot log. */
  readonly traceId: string;
  /** The classified failure that caused the guild to be disabled. */
  readonly error: DatabaseError;
}

/**
 * Bounded-backoff retry policy for transient connection failures.
 *
 * Defaults: up to 3 attempts (1 initial + 2 retries), 200 ms initial
 * delay doubling each retry, capped at 2 s. The policy is constructor-
 * injectable so tests can drive deterministic, fast retries.
 */
export interface RetryPolicy {
  /** Total attempts including the first. Must be >= 1. */
  readonly maxAttempts: number;
  /** Delay before the first retry, in milliseconds. */
  readonly initialDelayMs: number;
  /** Upper bound on any single backoff delay, in milliseconds. */
  readonly maxDelayMs: number;
}

/** Pool and timeout settings of the shared client, from the validated env. */
interface MongoClientSettings {
  /** Upper bound of pooled sockets for the whole process (`MONGO_MAX_POOL_SIZE`). */
  readonly maxPoolSize: number;
  /** How long an operation waits for a usable server (`MONGO_SERVER_SELECTION_TIMEOUT_MS`). */
  readonly serverSelectionTimeoutMS: number;
  /** Idle-read limit on a socket; `0` disables it (`MONGO_SOCKET_TIMEOUT_MS`). */
  readonly socketTimeoutMS: number;
}

/** Opens the shared client; injectable so tests run without a server. */
type ConnectFn = (uri: string, options: ConnectOptions) => Promise<Connection>;

/** Injectable sleep so tests advance backoff without real wall time. */
type SleepFn = (ms: number) => Promise<void>;

export interface MongoConnectionManagerOptions {
  readonly client: MongoClientSettings;
  /** Bounded-backoff policy for transient failures. */
  readonly retryPolicy?: RetryPolicy;
  /** Cooldown before retrying a transiently disabled guild or client. */
  readonly recoveryIntervalMs?: number;
  /** Granted only to the msg-archive composition root. */
  readonly archiveOwner?: ArchiveOwner;
  readonly sleep?: SleepFn;
  readonly connect?: ConnectFn;
}

const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 3,
  initialDelayMs: 200,
  maxDelayMs: 2_000,
});

/**
 * Upper bound on how long {@link ConnectionManager.closeAll} waits for
 * an in-flight open to settle. An open caught mid-retry against a dead
 * cluster can hold for tens of seconds — which is exactly when a
 * SIGTERM arrives — and the process-level shutdown budget is 5s. Better
 * to abandon the drain than to have the whole graceful path force-exit.
 */
const CLOSE_DRAIN_TIMEOUT_MS = 1_500;
const DEFAULT_RECOVERY_INTERVAL_MS = 60_000;

/** Discord snowflakes name guild databases; anything else could address another database. */
const GUILD_DATABASE_NAME = /^\d+$/;

interface RecoveryState extends DisabledGuildState {
  readonly retryAt: number;
}

const realSleep: SleepFn = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Opens a mongoose connection, closing it again when the first connect fails. */
const realConnect: ConnectFn = async (uri, options) => {
  const connection = mongoose.createConnection(uri, options);
  try {
    return await connection.asPromise();
  } catch (error: unknown) {
    await connection.close().catch(() => undefined);
    throw error;
  }
};

/** Generate a short, stable trace id for correlating logs to user messages. */
const generateTraceId = (): string => Math.random().toString(36).slice(2, 8).padStart(6, '0');

const blocks = (state: RecoveryState | undefined): state is RecoveryState =>
  state !== undefined && (!isTransient(state.error) || Date.now() < state.retryAt);

/**
 * Await `promises`, giving up after `timeoutMs`. Rejections are
 * expected here (a discarded open rejects by design), so they are
 * absorbed rather than propagated.
 */
const drainWithTimeout = async (
  promises: readonly Promise<unknown>[],
  timeoutMs: number,
): Promise<void> => {
  if (promises.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
  try {
    await Promise.race([Promise.allSettled(promises).then(() => undefined), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * Raised when an open finishes after a {@link ConnectionManager.closeAll}
 * that started while it was in flight.
 *
 * `closeAll` closes exactly what it can see; an open still in flight is
 * invisible to it. Caching the late arrival would publish a handle that no
 * later teardown knows about, so the open is discarded instead.
 *
 * A dedicated class because this is a *shutdown race*, not a connection
 * failure: the retry loop rethrows it untouched, so nothing is marked
 * disabled and no `[mongo] ... disabled` line is written for what is an
 * ordinary Ctrl+C.
 */
class ShutdownRaceError extends Error {
  public constructor(guildId: GuildId) {
    super(
      `connection for guild ${guildId} was discarded: the manager was closed while it was opening`,
    );
    this.name = 'ShutdownRaceError';
  }
}

/** The shared client failed to connect; the wrapped cause is the driver error. */
class ClientUnavailableError extends Error {
  public constructor(cause: unknown) {
    super('the shared MongoDB client could not connect', { cause });
    this.name = 'ClientUnavailableError';
  }
}

const assertSameGeneration = (opened: number, current: number, guildId: GuildId): void => {
  if (opened === current) return;
  throw new ShutdownRaceError(guildId);
};

/**
 * Connection acquisition contract. The production implementation is
 * {@link MongoConnectionManager}; integration tests use an adapter over an
 * externally managed connection (`test/helpers/static-connection-manager.ts`).
 */
export interface ConnectionManager {
  /**
   * Open (or return the cached) connection for `guildId`. The returned
   * `GuildConnection` carries the strongly-typed `GuildModels` map.
   *
   * Throws a {@link DatabaseError} if the open fails. Transient
   * failures are retried internally before the throw; a guild that
   * fails persistently (or exhausts its retries) is marked disabled —
   * see {@link isDisabled}. Later calls retry transient failures after
   * the recovery cooldown; the disabled marker remains until success.
   */
  getConnection(guildId: GuildId): Promise<GuildConnection>;
  /**
   * Query the disabled state of a guild. Returns `undefined` when the
   * guild is healthy (or has never been opened), or a
   * {@link DisabledGuildState} carrying the `traceId` and the
   * classified failure when the guild — or the shared client — has been
   * disabled.
   */
  isDisabled(guildId: GuildId): DisabledGuildState | undefined;
  /**
   * Close every open guild connection. Safe to call multiple times, and
   * the manager is reusable afterwards — a `getConnection` issued once
   * `closeAll` has resolved opens a fresh connection. While it is
   * running, `getConnection` rejects.
   */
  closeAll(): Promise<void>;
  /** Forget a single guild connection and its disabled marker; no-op otherwise. */
  close(guildId: GuildId): Promise<void>;
  /**
   * A driver handle on `guildId`'s database over the shared client, for
   * reading a guild this bot does not serve. Unlike {@link getConnection}
   * it registers no models, builds no indexes and runs no check, so it
   * never creates the database or a collection; it does not consult the
   * disabled markers. Throws a {@link DatabaseError} when the client cannot
   * connect, and a `TypeError` for a name that is not a guild id.
   */
  readDatabase(guildId: GuildId): Promise<mongo.Db>;
}

/**
 * Default {@link ConnectionManager}: one shared client, one `useDb` handle
 * per guild database.
 *
 * Connections are cached per guild id; concurrent `getConnection` calls
 * for the same guild dedupe via the in-flight promise, and concurrent
 * opens of different guilds share the one client connect.
 */
export class MongoConnectionManager implements ConnectionManager {
  private readonly cache = new Map<GuildId, GuildConnection>();
  private readonly pending = new Map<GuildId, Promise<GuildConnection>>();
  private readonly disabled = new Map<GuildId, RecoveryState>();
  /** Models of each guild database handle, registered and initialized once. */
  private registered = new WeakMap<Connection, Promise<GuildModels>>();
  /** Set while the shared client cannot connect; applies to every unopened guild. */
  private clientOutage: RecoveryState | undefined;
  private client: Promise<Connection> | undefined;
  private readonly retryPolicy: RetryPolicy;
  private readonly recoveryIntervalMs: number;
  private readonly sleep: SleepFn;
  private readonly connect: ConnectFn;
  /**
   * Bumped by every {@link closeAll}. An `open` that started before a
   * teardown and finishes after it belongs to a previous generation:
   * caching that connection would resurrect a handle the shutdown has
   * already accounted for, and nothing would ever close it.
   */
  private generation = 0;
  /**
   * True for the duration of {@link closeAll}. `closeAll` yields while
   * draining, and the generation counter only protects opens that
   * *started* before it. Refusing new work for the window closes the
   * "started during" hole; the flag clears afterwards so the manager stays
   * reusable.
   */
  private closing = false;

  /**
   * @param baseUri Base MongoDB URI without a database path; validated by
   *   the env schema. Each guild selects its own database on this client.
   */
  public constructor(
    private readonly baseUri: string,
    private readonly options: MongoConnectionManagerOptions,
  ) {
    this.recoveryIntervalMs = options.recoveryIntervalMs ?? DEFAULT_RECOVERY_INTERVAL_MS;
    if (!Number.isSafeInteger(this.recoveryIntervalMs) || this.recoveryIntervalMs <= 0) {
      throw new TypeError('recoveryIntervalMs must be a positive safe integer');
    }
    this.retryPolicy = options.retryPolicy ?? DEFAULT_RETRY_POLICY;
    this.sleep = options.sleep ?? realSleep;
    this.connect = options.connect ?? realConnect;
  }

  public async getConnection(guildId: GuildId): Promise<GuildConnection> {
    if (this.closing) throw new ShutdownRaceError(guildId);

    const cached = this.cache.get(guildId);
    if (cached !== undefined) return cached;

    const guildState = this.disabled.get(guildId);
    if (blocks(guildState)) throw guildState.error;
    if (blocks(this.clientOutage)) throw this.clientOutage.error;

    const inFlight = this.pending.get(guildId);
    if (inFlight !== undefined) return inFlight;

    // Deleted by identity, not by key: `closeAll` clears the map while
    // this promise is still settling, and a key-based delete would
    // evict a *successor* entry installed in the meantime, letting a
    // third caller start a duplicate open for the same guild.
    const promise: Promise<GuildConnection> = this.openWithRetry(guildId).finally(() => {
      if (this.pending.get(guildId) === promise) this.pending.delete(guildId);
    });
    this.pending.set(guildId, promise);
    return promise;
  }

  public isDisabled(guildId: GuildId): DisabledGuildState | undefined {
    if (this.cache.has(guildId)) return undefined;
    return this.disabled.get(guildId) ?? this.clientOutage;
  }

  /**
   * Forget the guild's cached handle and disabled marker, so the next
   * `getConnection` retries it. The handle shares the client's pool and
   * keeps its registered models, so nothing is closed here.
   */
  public async close(guildId: GuildId): Promise<void> {
    this.disabled.delete(guildId);
    this.cache.delete(guildId);
  }

  public async readDatabase(guildId: GuildId): Promise<mongo.Db> {
    if (!GUILD_DATABASE_NAME.test(guildId)) {
      throw new TypeError(`guild database name must be all digits, got "${guildId}"`);
    }
    try {
      return (await this.sharedClient()).getClient().db(guildId);
    } catch (raw: unknown) {
      const cause = raw instanceof ClientUnavailableError ? raw.cause : raw;
      throw databaseErrorFrom(cause, {
        operation: 'MongoConnectionManager.readDatabase',
        input: { guildId },
      });
    }
  }

  public async closeAll(): Promise<void> {
    this.generation += 1;
    this.closing = true;
    try {
      // Drain in-flight opens first. Each one sees the bumped generation
      // and rejects, so the teardown does not race a connection into the
      // cache behind its back. The drain is bounded: an open retrying
      // against a dead cluster must not consume the process-level
      // shutdown budget.
      const inFlight = [...this.pending.values()];
      this.pending.clear();
      await drainWithTimeout(inFlight, CLOSE_DRAIN_TIMEOUT_MS);
      this.disabled.clear();
      this.clientOutage = undefined;
      this.cache.clear();
      this.registered = new WeakMap();
      const client = this.client;
      this.client = undefined;
      // A client still connecting is closed whenever it settles; the
      // shutdown only waits for it within the same bound.
      if (client !== undefined) {
        await drainWithTimeout(
          [client.then((connection) => connection.close())],
          CLOSE_DRAIN_TIMEOUT_MS,
        );
      }
    } finally {
      this.closing = false;
    }
  }

  /** The shared client; a failed connect is forgotten so the next call retries it. */
  private sharedClient(): Promise<Connection> {
    if (this.client === undefined) {
      const { client, archiveOwner } = this.options;
      const attempt: Promise<Connection> = this.connect(this.baseUri, {
        maxPoolSize: client.maxPoolSize,
        serverSelectionTimeoutMS: client.serverSelectionTimeoutMS,
        socketTimeoutMS: client.socketTimeoutMS,
        ...(archiveOwner === 'msg-archive'
          ? { appName: ARCHIVE_PROCESS_ID, writeConcern: { w: 'majority', journal: true } }
          : {}),
      }).then(
        (connection) => {
          this.clientOutage = undefined;
          return connection;
        },
        (error: unknown) => {
          if (this.client === attempt) this.client = undefined;
          throw new ClientUnavailableError(error);
        },
      );
      this.client = attempt;
    }
    return this.client;
  }

  /**
   * Open with bounded-backoff retry. A transient error with attempts left
   * waits `initialDelayMs * 2^(attempt-1)` (capped) and tries again; a
   * persistent error, or exhausted retries, disables the guild — or every
   * guild, when the shared client is what failed — and rethrows the typed
   * {@link DatabaseError}.
   */
  private async openWithRetry(guildId: GuildId): Promise<GuildConnection> {
    const generation = this.generation;
    const { maxAttempts, initialDelayMs, maxDelayMs } = this.retryPolicy;
    let lastError: DatabaseError | undefined;
    let clientFailed = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      assertSameGeneration(generation, this.generation, guildId);
      try {
        const entry = await this.open(guildId, generation);
        assertSameGeneration(generation, this.generation, guildId);
        this.disabled.delete(guildId);
        this.cache.set(guildId, entry);
        return entry;
      } catch (raw: unknown) {
        // A teardown race is not a cluster failure: retrying or disabling
        // would both be wrong, and the caller is already going away.
        if (raw instanceof ShutdownRaceError) throw raw;
        assertSameGeneration(generation, this.generation, guildId);
        clientFailed = raw instanceof ClientUnavailableError;
        const cause = raw instanceof ClientUnavailableError ? raw.cause : raw;
        lastError =
          cause instanceof DatabaseError
            ? cause
            : databaseErrorFrom(cause, {
                operation: 'MongoConnectionManager.open',
                input: { guildId, attempt },
              });
        if (!isTransient(lastError) || attempt >= maxAttempts) break;
        await this.sleep(Math.min(initialDelayMs * 2 ** (attempt - 1), maxDelayMs));
      }
    }

    const error =
      lastError ??
      databaseErrorFrom(new Error('connection open produced no error'), {
        operation: 'MongoConnectionManager.open',
        input: { guildId },
      });
    if (clientFailed) this.markClientUnavailable(error);
    else this.markDisabled(guildId, error);
    throw error;
  }

  private async open(guildId: GuildId, generation: number): Promise<GuildConnection> {
    if (!GUILD_DATABASE_NAME.test(guildId)) {
      throw new TypeError(`guild database name must be all digits, got "${guildId}"`);
    }
    const client = await this.sharedClient();
    assertSameGeneration(generation, this.generation, guildId);
    const connection = client.useDb(guildId, { useCache: true });
    // The per-database health check: authorization and availability of this
    // guild's database, independent of every other guild on the client.
    await connection.listCollections();
    assertSameGeneration(generation, this.generation, guildId);
    const models = await this.modelsFor(connection, guildId);
    return {
      guildId,
      connection,
      models,
      ...(this.options.archiveOwner === undefined
        ? {}
        : { archiveOwner: this.options.archiveOwner }),
    };
  }

  /** Register and initialize a database's models once; later opens reuse them. */
  private modelsFor(connection: Connection, guildId: GuildId): Promise<GuildModels> {
    let models = this.registered.get(connection);
    if (models === undefined) {
      const built = buildGuildModels(connection);
      models = initGuildModels(built, guildId).then(() => built);
      this.registered.set(connection, models);
    }
    return models;
  }

  /**
   * Record a guild as disabled, generating the correlation `traceId`
   * and writing one operator-facing stderr line. Repeated failures keep
   * the trace id but refresh the error and cooldown for the next attempt.
   */
  private markDisabled(guildId: GuildId, error: DatabaseError): void {
    const previous = this.disabled.get(guildId);
    const traceId = previous?.traceId ?? generateTraceId();
    this.disabled.set(guildId, {
      traceId,
      error,
      retryAt: Date.now() + this.recoveryIntervalMs,
    });
    process.stderr.write(
      `[mongo] guild ${guildId} disabled after connection failure ` +
        `(code=${error.code}, traceId=${traceId}): ${error.message}\n`,
    );
  }

  /**
   * Record a client-level outage once per cooldown: every guild opening
   * concurrently reaches here with the same failure, and one line (and one
   * trace id) describes all of them.
   */
  private markClientUnavailable(error: DatabaseError): void {
    const previous = this.clientOutage;
    if (previous !== undefined && Date.now() < previous.retryAt) return;
    const traceId = previous?.traceId ?? generateTraceId();
    this.clientOutage = { traceId, error, retryAt: Date.now() + this.recoveryIntervalMs };
    process.stderr.write(
      `[mongo] database client unavailable; every unopened guild is disabled ` +
        `(code=${error.code}, traceId=${traceId}): ${error.message}\n`,
    );
  }
}
