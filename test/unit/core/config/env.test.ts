import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnvLoadError, loadEnv, readNpmConfigFlags } from '../../../../src/core/config/env';
import { captureStderrNdjson } from '../../../support/ndjson';

const validBase = {
  TOKEN: 'real-bot-token-value-xyz',
  CLIENT_ID: '123456789012345678',
  MONGO_URI: 'mongodb://db.example.com:27017',
  NODE_ENV: 'test',
} satisfies NodeJS.ProcessEnv;

describe('loadEnv', () => {
  // Every test captures stderr so the NDJSON written by handleFailure
  // does not leak into the test runner's output. Tests that need to
  // assert on the captured lines read from this handle directly.
  let stderrCapture: ReturnType<typeof captureStderrNdjson>;

  beforeEach(() => {
    stderrCapture = captureStderrNdjson();
  });

  afterEach(() => {
    stderrCapture.restore();
    vi.restoreAllMocks();
  });

  it('validates the recovery interval and supplies its default', () => {
    expect(loadEnv({ exitOnFailure: false, source: validBase }).MONGO_RECOVERY_INTERVAL_MS).toBe(
      60_000,
    );
    expect(
      loadEnv({
        exitOnFailure: false,
        source: { ...validBase, MONGO_RECOVERY_INTERVAL_MS: '5000' },
      }).MONGO_RECOVERY_INTERVAL_MS,
    ).toBe(5000);
    for (const value of ['0', '-1', '1.5', 'invalid', '2147483648']) {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_RECOVERY_INTERVAL_MS: value },
        }),
      ).toThrow(EnvLoadError);
    }
  });

  it('supplies the shared client pool and timeout defaults and validates overrides', () => {
    const defaults = loadEnv({ exitOnFailure: false, source: validBase });
    expect(defaults.MONGO_MAX_POOL_SIZE).toBe(50);
    expect(defaults.MONGO_SERVER_SELECTION_TIMEOUT_MS).toBe(30_000);
    expect(defaults.MONGO_SOCKET_TIMEOUT_MS).toBe(0);
    const tuned = loadEnv({
      exitOnFailure: false,
      source: {
        ...validBase,
        MONGO_MAX_POOL_SIZE: '20',
        MONGO_SERVER_SELECTION_TIMEOUT_MS: ' ',
        MONGO_SOCKET_TIMEOUT_MS: '120000',
      },
    });
    expect(tuned.MONGO_MAX_POOL_SIZE).toBe(20);
    expect(tuned.MONGO_SERVER_SELECTION_TIMEOUT_MS).toBe(30_000);
    expect(tuned.MONGO_SOCKET_TIMEOUT_MS).toBe(120_000);
    for (const [key, value] of [
      ['MONGO_MAX_POOL_SIZE', '0'],
      ['MONGO_MAX_POOL_SIZE', '1.5'],
      ['MONGO_SERVER_SELECTION_TIMEOUT_MS', '999'],
      ['MONGO_SOCKET_TIMEOUT_MS', '-1'],
    ] as const) {
      expect(() =>
        loadEnv({ exitOnFailure: false, source: { ...validBase, [key]: value } }),
      ).toThrow(EnvLoadError);
    }
  });

  it('accepts a MONGO_URI without a database path, with or without options', () => {
    for (const uri of [
      'mongodb://db.example.com:27017',
      'mongodb://db.example.com:27017/',
      'mongodb://db.example.com:27017/?authSource=admin&replicaSet=rs0',
    ]) {
      expect(
        loadEnv({ exitOnFailure: false, source: { ...validBase, MONGO_URI: uri } }).MONGO_URI,
      ).toBe(uri);
    }
  });

  it('rejects a MONGO_URI that names a database', () => {
    for (const uri of [
      'mongodb://db.example.com:27017/guilds',
      'mongodb://db.example.com:27017/admin?authSource=admin',
    ]) {
      expect(() =>
        loadEnv({ exitOnFailure: false, source: { ...validBase, MONGO_URI: uri } }),
      ).toThrow(/MONGO_URI must not name a database/);
    }
    // The read-only inspection account keeps whatever path it was given.
    expect(
      loadEnv({
        exitOnFailure: false,
        source: { ...validBase, MONGO_INSPECT_URI: 'mongodb://db.example.com:27017/admin' },
      }).MONGO_INSPECT_URI,
    ).toBe('mongodb://db.example.com:27017/admin');
  });

  it('accepts only absolute deployment readiness paths', () => {
    expect(
      loadEnv({
        exitOnFailure: false,
        source: {
          ...validBase,
          PLEIADES_READY_FILE: '/run/pleiades/ready.json',
        },
      }).PLEIADES_READY_FILE,
    ).toBe('/run/pleiades/ready.json');
    for (const value of ['', 'ready.json']) {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: {
            ...validBase,
            PLEIADES_READY_FILE: value,
          },
        }),
      ).toThrow(EnvLoadError);
    }
  });

  describe('success paths', () => {
    it('parses a valid environment and returns a frozen object', () => {
      const env = loadEnv({ exitOnFailure: false, source: { ...validBase } });
      expect(env.TOKEN).toBe('real-bot-token-value-xyz');
      expect(env.CLIENT_ID).toBe('123456789012345678');
      expect(env.MONGO_URI).toBe('mongodb://db.example.com:27017');
      expect(env.NODE_ENV).toBe('test');
      expect(env.LOG_LEVEL).toBe('info');
      expect(Object.isFrozen(env)).toBe(true);
    });

    it('accepts mongodb+srv:// scheme', () => {
      const env = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, MONGO_URI: 'mongodb+srv://cluster.example.com/' },
      });
      expect(env.MONGO_URI).toBe('mongodb+srv://cluster.example.com/');
    });

    it('strips unknown env vars from the returned object', () => {
      const env = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, RANDOM_THING: 'leak-me' } as NodeJS.ProcessEnv,
      });
      expect((env as Record<string, unknown>)['RANDOM_THING']).toBeUndefined();
    });

    it('treats empty LLM API keys as absent (operators leave unused providers blank)', () => {
      // Konata-style .env: declares every provider key but only fills xAI.
      const env = loadEnv({
        exitOnFailure: false,
        source: {
          ...validBase,
          OPENAI_API_KEY: '',
          ANTHROPIC_API_KEY: '   ',
          GEMINI_API_KEY: '',
          XAI_API_KEY: 'real-xai-key',
        },
      });
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.GEMINI_API_KEY).toBeUndefined();
      expect(env.XAI_API_KEY).toBe('real-xai-key');
    });

    it('carries CWA_API_KEY through and treats a blank one as absent', () => {
      // nijika's .env may keep the line blank to leave report polling off.
      const withKey = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, CWA_API_KEY: 'CWA-0000-test' },
      });
      expect(withKey.CWA_API_KEY).toBe('CWA-0000-test');
      for (const blank of ['', '   ']) {
        const env = loadEnv({ exitOnFailure: false, source: { ...validBase, CWA_API_KEY: blank } });
        expect(env.CWA_API_KEY).toBeUndefined();
        expect('CWA_API_KEY' in env).toBe(false);
      }
      expect(loadEnv({ exitOnFailure: false, source: validBase }).CWA_API_KEY).toBeUndefined();
    });
  });

  describe('failure paths', () => {
    it('aggregates every base-schema issue, not just the first', () => {
      expect(() => loadEnv({ exitOnFailure: false, source: {} })).toThrow(EnvLoadError);
      try {
        loadEnv({ exitOnFailure: false, source: {} });
      } catch (err) {
        expect(err).toBeInstanceOf(EnvLoadError);
        const paths = (err as EnvLoadError).issues.map((i) => i.path.join('.'));
        // TOKEN and CLIENT_ID failures are surfaced together. (zod's
        // superRefine for MONGO_URI runs only after base validation
        // succeeds, so it does not appear in this batch — its branch is
        // covered by the "requireDb" test below.)
        expect(paths).toEqual(expect.arrayContaining(['TOKEN', 'CLIENT_ID']));
        expect(paths.length).toBeGreaterThanOrEqual(2);
      }
    });

    it('surfaces the requireDb superRefine issue when base schema passes', () => {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_URI: undefined },
        }),
      ).toThrow(EnvLoadError);
      try {
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_URI: undefined },
        });
      } catch (err) {
        const paths = (err as EnvLoadError).issues.map((i) => i.path.join('.'));
        expect(paths).toContain('MONGO_URI');
      }
    });

    it('rejects a TOKEN containing a placeholder substring', () => {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, TOKEN: 'MTk4_your_token_here' },
        }),
      ).toThrow(EnvLoadError);
    });

    it('rejects mongodb URI without a host', () => {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_URI: 'mongodb://' },
        }),
      ).toThrow(EnvLoadError);
    });

    it('rejects mongodb URI with the wrong scheme', () => {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_URI: 'http://example.com' },
        }),
      ).toThrow(EnvLoadError);
    });

    it('accepts an optional MONGO_INSPECT_URI and names it when invalid', () => {
      expect(
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_INSPECT_URI: 'mongodb://reader@db.example.com:27017' },
        }).MONGO_INSPECT_URI,
      ).toBe('mongodb://reader@db.example.com:27017');
      let failure: unknown;
      try {
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, MONGO_INSPECT_URI: 'http://example.com' },
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(EnvLoadError);
      expect((failure as EnvLoadError).issues.map((issue) => issue.message)).toContain(
        'MONGO_INSPECT_URI must use the mongodb:// or mongodb+srv:// scheme',
      );
    });

    it('emits an NDJSON failure record to stderr before throwing', () => {
      expect(() => loadEnv({ exitOnFailure: false, source: {} })).toThrow(EnvLoadError);
      const lines = stderrCapture.lines();
      expect(lines.some((l) => l.event === 'env_load_failed' && l.level === 60)).toBe(true);
    });
  });

  describe('notification relay API', () => {
    const longKey = 'k'.repeat(32);

    it('accepts a port with a key of at least 32 characters', () => {
      const env = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, NOTIFY_API_PORT: '8787', NOTIFY_API_KEY: longKey },
      });
      expect(env.NOTIFY_API_PORT).toBe(8787);
      expect(env.NOTIFY_API_KEY).toBe(longKey);
    });

    it('treats a blank port as absent and needs no key without one', () => {
      const env = loadEnv({ exitOnFailure: false, source: { ...validBase, NOTIFY_API_PORT: ' ' } });
      expect('NOTIFY_API_PORT' in env).toBe(false);
      expect('NOTIFY_API_KEY' in env).toBe(false);
    });

    it.each([
      ['a port without a key', { NOTIFY_API_PORT: '8787' }],
      ['a port with a short key', { NOTIFY_API_PORT: '8787', NOTIFY_API_KEY: 'k'.repeat(31) }],
    ])('rejects %s without echoing the key', (_label, extra: NodeJS.ProcessEnv) => {
      let error: unknown;
      try {
        loadEnv({ exitOnFailure: false, source: { ...validBase, ...extra } });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(EnvLoadError);
      expect((error as EnvLoadError).issues.map((i) => i.path.join('.'))).toEqual([
        'NOTIFY_API_KEY',
      ]);
      expect(String((error as Error).message)).not.toContain('k'.repeat(31));
    });

    it.each(['0', '65536', '80.5', 'http'])('rejects port %s', (port) => {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, NOTIFY_API_PORT: port, NOTIFY_API_KEY: longKey },
        }),
      ).toThrow(EnvLoadError);
    });
  });

  describe('health port', () => {
    it('accepts a port of its own', () => {
      const env = loadEnv({ exitOnFailure: false, source: { ...validBase, HEALTH_PORT: '4102' } });
      expect(env.HEALTH_PORT).toBe(4102);
    });

    it('rejects a port an API already serves /healthz on', () => {
      let error: unknown;
      try {
        loadEnv({
          exitOnFailure: false,
          source: {
            ...validBase,
            HEALTH_PORT: '8787',
            NOTIFY_API_PORT: '8787',
            NOTIFY_API_KEY: 'k'.repeat(32),
          },
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(EnvLoadError);
      expect((error as EnvLoadError).issues.map((i) => i.path.join('.'))).toEqual(['HEALTH_PORT']);
    });
  });

  describe('earthquake alert API', () => {
    const longKey = 'e'.repeat(32);

    it('accepts a port with a key of at least 32 characters', () => {
      const env = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, EARTHQUAKE_ALERT_PORT: '4000', EARTHQUAKE_ALERT_KEY: longKey },
      });
      expect(env.EARTHQUAKE_ALERT_PORT).toBe(4000);
      expect(env.EARTHQUAKE_ALERT_KEY).toBe(longKey);
    });

    it('is optional: a blank port reads as absent and needs no key', () => {
      const env = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, EARTHQUAKE_ALERT_PORT: '' },
      });
      expect('EARTHQUAKE_ALERT_PORT' in env).toBe(false);
      expect('EARTHQUAKE_ALERT_KEY' in env).toBe(false);
    });

    it.each([
      ['a port without a key', { EARTHQUAKE_ALERT_PORT: '4000' }],
      [
        'a port with a short key',
        { EARTHQUAKE_ALERT_PORT: '4000', EARTHQUAKE_ALERT_KEY: 'e'.repeat(31) },
      ],
    ])('rejects %s without echoing the key', (_label, extra: NodeJS.ProcessEnv) => {
      let error: unknown;
      try {
        loadEnv({ exitOnFailure: false, source: { ...validBase, ...extra } });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(EnvLoadError);
      expect((error as EnvLoadError).issues.map((i) => i.path.join('.'))).toEqual([
        'EARTHQUAKE_ALERT_KEY',
      ]);
      expect(String((error as Error).message)).not.toContain('e'.repeat(31));
    });

    it.each(['0', '65536', '80.5', 'http'])('rejects port %s', (port) => {
      expect(() =>
        loadEnv({
          exitOnFailure: false,
          source: { ...validBase, EARTHQUAKE_ALERT_PORT: port, EARTHQUAKE_ALERT_KEY: longKey },
        }),
      ).toThrow(EnvLoadError);
    });

    it('ignores a leftover PORT from the retired webhook', () => {
      const env = loadEnv({ exitOnFailure: false, source: { ...validBase, PORT: '3000' } });
      expect('PORT' in env).toBe(false);
    });
  });

  describe('LOG_RETENTION_DAYS', () => {
    const days = (value: string | undefined): number =>
      loadEnv({
        exitOnFailure: false,
        source: { ...validBase, ...(value === undefined ? {} : { LOG_RETENTION_DAYS: value }) },
      }).LOG_RETENTION_DAYS;

    it('defaults to 90 days', () => {
      expect(days(undefined)).toBe(90);
    });

    it('accepts a positive count and 0 (disabled)', () => {
      expect(days('14')).toBe(14);
      expect(days('0')).toBe(0);
    });

    it('fails startup on blank, negative, fractional or non-numeric values', () => {
      for (const bad of ['', ' ', '-1', '1.5', 'abc', '1e2', '99999']) {
        expect(() => days(bad), bad).toThrow(EnvLoadError);
      }
    });
  });

  describe('LOG_DIR', () => {
    const load = (value: string) =>
      loadEnv({ exitOnFailure: false, source: { ...validBase, LOG_DIR: value } });

    it('is absent when unset, so the readers keep their `logs` default', () => {
      expect('LOG_DIR' in loadEnv({ exitOnFailure: false, source: validBase })).toBe(false);
    });

    it('accepts relative and absolute paths, and empty to turn file logs off', () => {
      expect(load('logs').LOG_DIR).toBe('logs');
      expect(load('/var/log/pleiades').LOG_DIR).toBe('/var/log/pleiades');
      expect(load('').LOG_DIR).toBe('');
    });

    it('fails startup on a blank-looking or whitespace-padded path', () => {
      for (const bad of [' ', '\t', ' /var/log/pleiades', 'logs\n']) {
        let error: unknown;
        try {
          load(bad);
        } catch (caught) {
          error = caught;
        }
        expect(error, JSON.stringify(bad)).toBeInstanceOf(EnvLoadError);
        expect((error as EnvLoadError).issues[0]?.path).toEqual(['LOG_DIR']);
      }
    });
  });

  describe('production + debug warning', () => {
    it('writes a warn NDJSON line when NODE_ENV=production and LOG_LEVEL=debug', () => {
      const env = loadEnv({
        exitOnFailure: false,
        source: { ...validBase, NODE_ENV: 'production', LOG_LEVEL: 'debug' },
      });
      expect(env.LOG_LEVEL).toBe('debug');
      const lines = stderrCapture.lines();
      expect(
        lines.some((l) => l.event === 'env_loaded_with_debug_in_production' && l.level === 40),
      ).toBe(true);
    });
  });

  describe('exit-on-failure guard', () => {
    it('calls process.exit(1) when exitOnFailure=true', () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
        throw new Error(`__test_exit:${code}`);
      }) as never);

      expect(() => loadEnv({ exitOnFailure: true, source: {} })).toThrow('__test_exit:1');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });
});

describe('readNpmConfigFlags', () => {
  it('maps kebab-case flags to their npm_config_ variables and omits unset ones', () => {
    const flags = readNpmConfigFlags(['t', 'dry-run', 'dev-guild', 'keep-guild-commands'], {
      npm_config_t: 'true',
      npm_config_dry_run: 'true',
      npm_config_dev_guild: '123456789012345678',
      npm_config_unrelated: 'x',
    });

    expect(flags).toEqual({ t: 'true', 'dry-run': 'true', 'dev-guild': '123456789012345678' });
    expect(Object.isFrozen(flags)).toBe(true);
  });

  it('keeps an empty value npm set for a disabled flag', () => {
    expect(readNpmConfigFlags(['dry-run'], { npm_config_dry_run: '' })).toEqual({ 'dry-run': '' });
  });
});
