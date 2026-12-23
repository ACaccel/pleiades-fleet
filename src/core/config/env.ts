/**
 * Environment variable schema and loader for a single bot process.
 *
 * Each bot is launched as its own Node process and reads its own `.env`
 * file (e.g. `src/bot/nijika/.env`). This module is the single typed
 * entry point — call `loadEnv()` once during startup; failure is fatal
 * and exits with a listing of every missing/invalid key (fail-fast).
 *
 * Bootstrap-circularity note: this module intentionally writes errors to
 * `process.stderr.write` rather than going through the structured logger.
 * The logger depends on LOG_LEVEL (loaded here), so logger initialisation
 * cannot precede env loading. Do not "fix" this by importing the logger.
 *
 * Security note: never log the parsed object directly. Use the redacting
 * logger (which honours REDACT_FIELD_NAMES in `./redact.ts`) for any
 * downstream observation. The parsed return value is frozen so callers
 * cannot mutate it into something a redactor would not catch.
 *
 * Reserved env-var prefixes:
 *   - `INTEGRATION_*` is owned by `test/integration/setup.ts` (e.g.
 *     `INTEGRATION_MONGO_URI` published by the mongodb-memory-server
 *     globalSetup). Do not promote any `INTEGRATION_*` key into this
 *     schema; tests own that namespace.
 */
import { z } from 'zod';
import * as path from 'path';

import { DEFAULT_LOG_RETENTION_DAYS, parseLogRetentionDays } from '../logger/log-retention';

/**
 * Regex matched against TOKEN and CLIENT_ID values — substring match,
 * case-insensitive, so a leaked placeholder like
 * `MTk4...your_token_here` is rejected, not only the exact string
 * `your_token`.
 *
 * Exported so test suites and a future "scan all bot env files" tool can
 * reuse the same definition without drifting.
 */
const PLACEHOLDER_TOKEN_PATTERN =
  /(your[_-]?(token|client[_-]?id|secret)|xxx{2,}|changeme|placeholder|example|todo)/i;

/**
 * Default for `MONGO_READY_TIMEOUT_SECONDS`: two minutes lets a MongoDB that starts
 * in the same boot as the bots come up; one still down after that exits 1, so the
 * supervisor's restart policy takes over instead of a bot running without its data.
 */
const DEFAULT_MONGO_READY_TIMEOUT_SECONDS = 120;

const nonPlaceholder = (label: string) =>
  z
    .string()
    .min(1, `${label} is required`)
    .refine(
      (v) => !PLACEHOLDER_TOKEN_PATTERN.test(v),
      `${label} contains a placeholder substring (e.g. "your_token", "changeme")`,
    );

const parseUrl = (value: string): URL | undefined => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

const mongoUriSchema = (label: string) =>
  z
    .string()
    .refine(
      (v) => v.startsWith('mongodb://') || v.startsWith('mongodb+srv://'),
      `${label} must use the mongodb:// or mongodb+srv:// scheme`,
    )
    .refine(
      (v) => (parseUrl(v)?.hostname.length ?? 0) > 0,
      `${label} must include a non-empty host`,
    );

/**
 * The bot's base URI. Each guild selects its own database on the one client,
 * so a database path would silently change the authentication database and
 * name nothing the bot uses; query options such as `authSource` stay.
 */
const baseMongoUriSchema = mongoUriSchema('MONGO_URI').refine(
  (v) => ['', '/'].includes(parseUrl(v)?.pathname ?? '/'),
  'MONGO_URI must not name a database: end the host part with "/" or nothing, then optional "?options"',
);

/** A whole number with a default; a blank value keeps the default. */
const integerSetting = (min: number, max: number, fallback: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim().length === 0 ? undefined : v),
    z.coerce.number().int().min(min).max(max).default(fallback),
  );

// Optional third-party API keys (the LLM providers and the CWA open-data
// API). These live in the typed Env so their consumers receive them
// through the composition root rather than reading `process.env`
// directly. A bot that does not use a given service simply omits the
// key — for the LLM providers the registry's missing-key gate at
// `resolve(name)` time emits a `MissingApiKeyError` which surfaces
// only when something actually asks for that provider.
//
// Treat empty / whitespace-only values as absent. Operators frequently
// keep one .env template per repo with every provider key listed and
// fill in only the ones they use (e.g. Konata uses xAI, leaves
// OPENAI_API_KEY=, ANTHROPIC_API_KEY=, GEMINI_API_KEY= blank). Without
// this preprocess the empty string survives into `.min(1)` and
// `loadEnv` rejects an otherwise-valid deployment.
const optionalApiKeySchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim().length === 0 ? undefined : v),
  z.string().min(1).optional(),
);

/** An optional TCP port (1–65535); a blank value means absent. */
const optionalPortSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim().length === 0 ? undefined : v),
  z.coerce.number().int().min(1).max(65_535).optional(),
);

/**
 * The typed environment contract, as a zod shape.
 *
 * `Env` is derived from this rather than restated: a hand-written type
 * beside a hand-written destructure once let a key exist in both the
 * schema and the type while never reaching the returned object. Adding
 * a key here updates the type, the runtime projection, and the contract
 * test at once.
 */
const envShape = {
  /** Absolute directory containing the deployment-owned CJK and emoji fonts. */
  PLEIADES_FONT_DIR: z
    .string()
    .refine(path.isAbsolute, 'PLEIADES_FONT_DIR must be absolute')
    .optional(),
  /** Writable data root for attachments and persona images; unset keeps `./data`. */
  PLEIADES_DATA_DIR: z
    .string()
    .refine(path.isAbsolute, 'PLEIADES_DATA_DIR must be absolute')
    .optional(),
  /** Absolute path of the bot's `config.json`; unset keeps the file beside its entry point. */
  PLEIADES_CONFIG_FILE: z
    .string()
    .refine(path.isAbsolute, 'PLEIADES_CONFIG_FILE must be absolute')
    .optional(),
  /** Deployment-owned marker path; unset for ordinary interactive startup. */
  PLEIADES_READY_FILE: z
    .string()
    .refine(path.isAbsolute, 'PLEIADES_READY_FILE must be absolute')
    .optional(),
  TOKEN: nonPlaceholder('TOKEN'),
  CLIENT_ID: nonPlaceholder('CLIENT_ID'),
  MONGO_URI: baseMongoUriSchema.optional(),
  /**
   * Read-only account for nijika's `/db` inspection. Required only when
   * nijika enables that command; startup rejects an account that can write.
   */
  MONGO_INSPECT_URI: mongoUriSchema('MONGO_INSPECT_URI').optional(),
  /**
   * Seconds a bot waits for MongoDB to accept connections before it logs in
   * to Discord; `0` skips the wait. A blank value keeps the default.
   */
  MONGO_READY_TIMEOUT_SECONDS: integerSetting(0, 600, DEFAULT_MONGO_READY_TIMEOUT_SECONDS),
  /** Cooldown and polling interval for transient per-guild connection failures. */
  MONGO_RECOVERY_INTERVAL_MS: z.coerce.number().int().positive().max(2_147_483_647).default(60_000),
  /** Pooled connections the bot's one MongoDB client may open, shared by every guild. */
  MONGO_MAX_POOL_SIZE: integerSetting(1, 1_000, 50),
  /** Milliseconds an operation waits for a usable MongoDB server before failing. */
  MONGO_SERVER_SELECTION_TIMEOUT_MS: integerSetting(1_000, 600_000, 30_000),
  /** Milliseconds a socket may wait for a reply; `0` (default) never times out. */
  MONGO_SOCKET_TIMEOUT_MS: integerSetting(0, 2_147_483_647, 0),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  /**
   * Root of the file logs, relative to the working directory unless absolute;
   * unset keeps `logs`, empty turns file logs off. The bootstrap logger and
   * `readLogDirectory` read it before this validation runs, so a value they
   * would interpret differently (surrounding whitespace, a blank-looking path)
   * fails startup here instead.
   */
  LOG_DIR: z
    .string()
    .refine(
      (v) => v === '' || (v.trim() === v && !v.includes('\0')),
      'LOG_DIR must be empty (no file logs) or a path without surrounding whitespace',
    )
    .optional(),
  /**
   * Days of file logs to keep; `0` disables pruning. Digits only so a
   * blank or malformed value fails startup instead of reading as `0`.
   */
  LOG_RETENTION_DAYS: z
    .string()
    .default(String(DEFAULT_LOG_RETENTION_DAYS))
    .transform((raw, ctx) => {
      const days = parseLogRetentionDays(raw);
      if (days === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'LOG_RETENTION_DAYS must be a whole number of days (0 disables pruning)',
        });
        return z.NEVER;
      }
      return days;
    }),
  /** Optional per-provider LLM API keys. Absent when the deployment does not use that provider. */
  OPENAI_API_KEY: optionalApiKeySchema,
  ANTHROPIC_API_KEY: optionalApiKeySchema,
  GEMINI_API_KEY: optionalApiKeySchema,
  XAI_API_KEY: optionalApiKeySchema,
  /**
   * Central Weather Administration open-data key for nijika's earthquake
   * reports. Optional: without it the report poller stays off; early-warning
   * alerts are unaffected.
   */
  CWA_API_KEY: optionalApiKeySchema,
  /**
   * Loopback port for nijika's earthquake early-warning API. Optional:
   * without it the alert API stays off. Requires {@link EARTHQUAKE_ALERT_KEY}.
   */
  EARTHQUAKE_ALERT_PORT: optionalPortSchema,
  /** Bearer secret for the earthquake alert API; required with its port. */
  EARTHQUAKE_ALERT_KEY: optionalApiKeySchema,
  /**
   * Loopback port for konata's notification relay API. Optional: without it
   * the relay stays off. Requires {@link NOTIFY_API_KEY} or {@link NOTIFY_API_KEYS}.
   */
  NOTIFY_API_PORT: optionalPortSchema,
  /** Shared bearer secret of the notification relay API, for routes that name no callers. */
  NOTIFY_API_KEY: optionalApiKeySchema,
  /**
   * Per-caller bearer secrets of the notification relay API, as comma-separated
   * `name=key` pairs, for routes that list `callers`.
   */
  NOTIFY_API_KEYS: optionalApiKeySchema,
  /**
   * Loopback port of a listener that serves only `GET /healthz`, for a bot
   * without an API port. Optional; the notification relay and earthquake
   * alert APIs answer `/healthz` on their own ports.
   */
  HEALTH_PORT: optionalPortSchema,
} as const;

/** Shortest accepted notification relay key, so a guessable secret fails startup. */
export const NOTIFY_API_KEY_MIN_LENGTH = 32;

/** Shortest accepted earthquake alert key, for the same reason. */
export const EARTHQUAKE_ALERT_KEY_MIN_LENGTH = 32;

// A plain object schema strips the unknown variables Node, the OS and shell
// tooling add, so only the typed keys above reach callers.
const envSchema = z.object(envShape);

export type Env = Readonly<z.infer<typeof envSchema>>;

/**
 * Every typed key {@link loadEnv} can carry through to its result.
 *
 * Exported so the env contract tests can assert the closure at runtime,
 * complementing the compile-time guarantee `Env` gets from the same shape.
 */
export const ENV_KEYS: readonly (keyof Env)[] = Object.freeze(
  Object.keys(envShape) as (keyof Env)[],
);

/**
 * Structured aggregation of every zod validation failure for the parsed
 * environment, so a single failure prints all problems at once.
 */
export class EnvLoadError extends Error {
  public readonly issues: readonly z.core.$ZodIssue[];

  public constructor(issues: readonly z.core.$ZodIssue[]) {
    const summary = issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    super(`Environment validation failed:\n${summary}`);
    this.name = 'EnvLoadError';
    this.issues = issues;
  }
}

interface LoadEnvOptions {
  /** Require MONGO_URI to be present and valid. Defaults to true. */
  requireDb?: boolean;
  /** When true (default), validation failure exits the process. */
  exitOnFailure?: boolean;
  /** Override source object — primarily for unit tests. Defaults to process.env. */
  source?: NodeJS.ProcessEnv;
}

/**
 * Load and validate environment variables for the current bot process.
 *
 * @throws {EnvLoadError} when validation fails and `exitOnFailure` is false.
 * @returns a frozen {@link Env} containing only the typed, known keys.
 */
export const loadEnv = (options: LoadEnvOptions = {}): Env => {
  const { requireDb = true, exitOnFailure = true, source } = options;

  const schema = envSchema.superRefine((value, ctx) => {
    if (requireDb && value.MONGO_URI === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGO_URI'],
        message: 'MONGO_URI is required for this bot',
      });
    }
    if (
      value.NOTIFY_API_PORT !== undefined &&
      (value.NOTIFY_API_KEY === undefined
        ? value.NOTIFY_API_KEYS === undefined
        : value.NOTIFY_API_KEY.length < NOTIFY_API_KEY_MIN_LENGTH)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['NOTIFY_API_KEY'],
        message: `NOTIFY_API_KEY of at least ${NOTIFY_API_KEY_MIN_LENGTH} characters, or NOTIFY_API_KEYS, is required when NOTIFY_API_PORT is set`,
      });
    }
    if (
      value.EARTHQUAKE_ALERT_PORT !== undefined &&
      (value.EARTHQUAKE_ALERT_KEY === undefined ||
        value.EARTHQUAKE_ALERT_KEY.length < EARTHQUAKE_ALERT_KEY_MIN_LENGTH)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['EARTHQUAKE_ALERT_KEY'],
        message: `EARTHQUAKE_ALERT_KEY of at least ${EARTHQUAKE_ALERT_KEY_MIN_LENGTH} characters is required when EARTHQUAKE_ALERT_PORT is set`,
      });
    }
    if (
      value.HEALTH_PORT !== undefined &&
      (value.HEALTH_PORT === value.NOTIFY_API_PORT ||
        value.HEALTH_PORT === value.EARTHQUAKE_ALERT_PORT)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['HEALTH_PORT'],
        message: 'HEALTH_PORT must differ from the API ports, which already serve /healthz',
      });
    }
  });

  const parseResult = schema.safeParse(source ?? process.env);
  if (!parseResult.success) {
    return handleFailure(parseResult.error.issues, exitOnFailure);
  }

  // A blank optional value parses to `undefined`; omit it like an absent
  // one, so `'KEY' in env` stays a meaningful test.
  const env = Object.freeze(
    Object.fromEntries(Object.entries(parseResult.data).filter(([, value]) => value !== undefined)),
  ) as Env;

  if (env.NODE_ENV === 'production' && env.LOG_LEVEL === 'debug') {
    process.stderr.write(
      buildJsonLine('warn', 'env_loaded_with_debug_in_production', {
        message: 'LOG_LEVEL=debug in production may leak verbose data; consider info or warn.',
      }) + '\n',
    );
  }

  return env;
};

/**
 * Read the `npm_config_<flag>` variables npm sets for script flags.
 *
 * `npm run <script> --some-flag` without a `--` separator does not pass
 * the flag to the script: npm consumes it and exports
 * `npm_config_some_flag` instead (`"true"` for a bare flag, the value
 * for `--some-flag=value`). CLIs that accept the separator-free form
 * read those variables through this helper so the raw `process.env`
 * access stays in this module.
 *
 * Flag names are given in their kebab-case CLI spelling (`dry-run`);
 * the result is keyed the same way and omits flags npm did not set.
 */
export const readNpmConfigFlags = <const K extends string>(
  flags: readonly K[],
  source: NodeJS.ProcessEnv = process.env,
): Readonly<Partial<Record<K, string>>> => {
  const out: Partial<Record<K, string>> = {};
  for (const flag of flags) {
    const value = source[`npm_config_${flag.replace(/-/g, '_')}`];
    if (value !== undefined) out[flag] = value;
  }
  return Object.freeze(out);
};

const handleFailure = (issues: readonly z.core.$ZodIssue[], exitOnFailure: boolean): never => {
  const error = new EnvLoadError(issues);
  const payload = {
    issues: issues.map((i) => ({
      path: i.path.join('.') || '(root)',
      code: i.code,
      message: i.message,
    })),
  };

  process.stderr.write(buildJsonLine('fatal', 'env_load_failed', payload) + '\n');
  if (process.stderr.isTTY) {
    process.stderr.write(`\n${error.message}\n`);
  }

  if (exitOnFailure) {
    // Set exitCode before exit so any synchronous teardown sees the failure
    // state (process.exit alone bypasses pending microtasks but some
    // monitors read exitCode separately).
    process.exitCode = 1;
    process.exit(1);
  }
  throw error;
};

/**
 * The process environment for the readers that run before or without
 * {@link loadEnv}: the bootstrap logger and the deployment path helpers. They
 * parse leniently and leave validation to `loadEnv`; nothing else reads the
 * environment directly.
 */
export const processEnvironment = (): NodeJS.ProcessEnv => process.env;

/**
 * Pino numeric level mapping. We emit numeric levels here so the
 * bootstrap NDJSON line is wire-compatible with downstream pino logs
 * and a single aggregator parser can read both.
 */
const PINO_LEVEL: Record<'fatal' | 'warn', number> = { fatal: 60, warn: 40 };

const buildJsonLine = (
  level: 'fatal' | 'warn',
  event: string,
  data: Record<string, unknown>,
): string =>
  JSON.stringify({
    level: PINO_LEVEL[level],
    levelLabel: level,
    event,
    pid: process.pid,
    time: Date.now(),
    ...data,
  });

/**
 * The Canvas font directory: `PLEIADES_FONT_DIR`, which the launchers set
 * (`scripts/runtime.mjs` to the checkout's `.fonts`, `bin/start.cjs` to the
 * release's `fonts`), else `.fonts` under the working directory.
 */
export const readCanvasFontDirectory = (
  source: NodeJS.ProcessEnv = process.env,
  workingDirectory: string = process.cwd(),
): string => {
  const directory = source.PLEIADES_FONT_DIR ?? path.resolve(workingDirectory, '.fonts');
  if (!path.isAbsolute(directory)) throw new Error('PLEIADES_FONT_DIR must be absolute.');
  return directory;
};
