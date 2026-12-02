/**
 * Operator-supplied files of one personality: its `.env` and `config.json`.
 *
 * The original deployment symlinks both into `src/bot/<name>/`. A read-only
 * release supplies the environment through the process (for example a systemd
 * `EnvironmentFile`) and points `PLEIADES_CONFIG_FILE` at the config instead.
 * The `src/bot/<name>/` locations remain the fallbacks, so both layouts work.
 */
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { parseEnv } from 'node:util';

import { loadEnv, readBotConfigFile, type Env } from '../core/config';

import { parseBotConfig, type BotConfig, type BotName } from './config-schema';

/**
 * Load the personality's `.env` into `process.env` when the file exists.
 * Variables already set by the process win, and a missing file is not an
 * error: the typed env schema decides whether what is present suffices.
 */
export const loadBotEnvFile = (name: string): void => {
  const file = defaultBotEnvFile(name);
  if (existsSync(file)) process.loadEnvFile(file);
};

/** The personality's `.env`, relative to the working directory (the project root). */
const defaultBotEnvFile = (name: string): string => `./src/bot/${name}/.env`;

/**
 * The personality's validated env for a tool that serves several bots in one
 * process (`npm run register`): its `.env` parsed on its own rather than loaded
 * into `process.env`, where the first bot's keys would win for every later
 * one. Without a `.env`, the process environment is used.
 *
 * @throws {EnvLoadError} when the result fails the env schema.
 */
export const loadBotEnvFor = (name: string): Env => {
  const file = defaultBotEnvFile(name);
  return loadEnv({
    requireDb: false,
    exitOnFailure: false,
    ...(existsSync(file) ? { source: parseEnv(readFileSync(file, 'utf8')) } : {}),
  });
};

/** `PLEIADES_CONFIG_FILE`, when set: one bot's config, wherever it lives. */
export const configFileOverride = (): string | undefined => {
  const file = readBotConfigFile('');
  return file === '' ? undefined : file;
};

/**
 * The `config.json` beside the personality's entry point.
 * @public Used by `bin/start.cjs --check`, which static analysis cannot see.
 */
export const defaultBotConfigFile = (name: string): string =>
  path.resolve(__dirname, name, 'config.json');

/**
 * Read and validate the personality's `config.json`, from
 * `PLEIADES_CONFIG_FILE` or else the file beside its entry point.
 *
 * @throws {Error} when the file is unreadable, not JSON, or fails the bot's
 *   config schema (`src/bot/config-schema.ts`), listing every problem.
 */
export const loadBotConfig = <B extends BotName>(name: B): BotConfig<B> => {
  const file = readBotConfigFile(defaultBotConfigFile(name));
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (cause) {
    throw new Error(`Cannot load config for ${name} from ${file}: ${(cause as Error).message}`, {
      cause,
    });
  }
  return parseBotConfig(name, parsed, file);
};
