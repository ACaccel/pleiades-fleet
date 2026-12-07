import type { Env } from '../../../src/core/config';

/**
 * A typed `Env` as `loadEnv` would produce it, without validation, so a test
 * can construct a bot with exactly the keys it cares about (including
 * combinations `loadEnv` rejects, to exercise the bot's own checks).
 */
export const testEnv = (overrides: Partial<Env> = {}): Env =>
  Object.freeze({
    TOKEN: 'test-token',
    CLIENT_ID: 'test-client',
    MONGO_READY_TIMEOUT_SECONDS: 120,
    MONGO_RECOVERY_INTERVAL_MS: 60_000,
    MONGO_MAX_POOL_SIZE: 50,
    MONGO_SERVER_SELECTION_TIMEOUT_MS: 30_000,
    MONGO_SOCKET_TIMEOUT_MS: 0,
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    LOG_RETENTION_DAYS: 90,
    ...overrides,
  } as Env);
