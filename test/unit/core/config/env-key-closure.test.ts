/**
 * Env key-closure contract.
 *
 * `loadEnv` projects the parsed environment onto the schema's own keys
 * so `.passthrough()` cannot leak unknown variables to callers. A
 * hand-written projection can silently drop a key that the schema and the
 * `Env` type both declare, so its feature reports "service unavailable" on
 * a correctly configured deployment.
 *
 * The contract asserted here is closure in both directions: every key
 * the schema declares comes back out, and nothing else does.
 */
import { describe, expect, it } from 'vitest';

import { ENV_KEYS, loadEnv } from '../../../../src/core/config/env';

/**
 * A source populating every declared key with a schema-valid value.
 * Values are placeholder-free on purpose: the schema rejects the
 * obvious `your_token` / `changeme` forms.
 */
const FULL_SOURCE: NodeJS.ProcessEnv = {
  TOKEN: 'real-bot-token-value-xyz',
  CLIENT_ID: '123456789012345678',
  MONGO_URI: 'mongodb://db.internal:27017',
  MONGO_INSPECT_URI: 'mongodb://inspector@db.internal:27017/?authSource=admin',
  MONGO_READY_TIMEOUT_SECONDS: '90',
  MONGO_RECOVERY_INTERVAL_MS: '5000',
  MONGO_MAX_POOL_SIZE: '20',
  MONGO_SERVER_SELECTION_TIMEOUT_MS: '10000',
  MONGO_SOCKET_TIMEOUT_MS: '60000',
  NODE_ENV: 'test',
  LOG_LEVEL: 'warn',
  LOG_DIR: '/var/log/pleiades-test',
  LOG_RETENTION_DAYS: '30',
  PLEIADES_FONT_DIR: '/opt/pleiades-fleet/fonts',
  PLEIADES_DATA_DIR: '/var/lib/pleiades-test',
  PLEIADES_CONFIG_FILE: '/etc/pleiades-test/config.json',
  PLEIADES_READY_FILE: '/run/pleiades-test/ready.json',
  OPENAI_API_KEY: 'sk-openai',
  ANTHROPIC_API_KEY: 'sk-anthropic',
  GEMINI_API_KEY: 'sk-gemini',
  XAI_API_KEY: 'sk-xai',
  CWA_API_KEY: 'cwa-key',
  EARTHQUAKE_ALERT_PORT: '4000',
  EARTHQUAKE_ALERT_KEY: 'x'.repeat(32),
  NOTIFY_API_PORT: '8787',
  NOTIFY_API_KEY: 'x'.repeat(32),
  NOTIFY_API_KEYS: `caller=${'y'.repeat(32)}`,
  HEALTH_PORT: '4102',
};

describe('Env key closure', () => {
  it('populates the fixture with every declared key', () => {
    // Guards the fixture itself: a key added to the schema without a
    // value here would make the closure assertion below vacuous.
    expect([...ENV_KEYS].sort()).toEqual(Object.keys(FULL_SOURCE).sort());
  });

  it('returns exactly the declared keys when every one is supplied', () => {
    const env = loadEnv({ exitOnFailure: false, source: { ...FULL_SOURCE } });
    expect(Object.keys(env).sort()).toEqual([...ENV_KEYS].sort());
  });

  it('carries an optional API key through to the result', () => {
    const env = loadEnv({ exitOnFailure: false, source: { ...FULL_SOURCE } });
    expect(env.CWA_API_KEY).toBe('cwa-key');
  });

  it('drops keys the schema does not declare', () => {
    const env = loadEnv({
      exitOnFailure: false,
      source: { ...FULL_SOURCE, HOME: '/root', SOME_OTHER_TOOL_TOKEN: 'nope' },
    });
    expect(Object.keys(env).sort()).toEqual([...ENV_KEYS].sort());
  });
});
