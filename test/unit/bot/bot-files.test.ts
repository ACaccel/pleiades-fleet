import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  configFileOverride,
  defaultBotConfigFile,
  loadBotConfig,
  loadBotEnvFile,
  loadBotEnvFor,
} from '../../../src/bot/bot-files';
import { loadEnv } from '../../../src/core/config/env';

describe('bot files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bot-files-'));
  });
  afterEach(() => {
    delete process.env.PLEIADES_CONFIG_FILE;
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the config from PLEIADES_CONFIG_FILE', () => {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ commands: ['help'] }));
    process.env.PLEIADES_CONFIG_FILE = file;
    expect(loadBotConfig('konata')).toEqual({ commands: ['help'] });
  });

  it('falls back to the file beside the bot entry point', () => {
    expect(defaultBotConfigFile('gopher')).toBe(
      join(__dirname, '..', '..', '..', 'src', 'bot', 'gopher', 'config.json'),
    );
  });

  it('returns the file as written once it passes the bot schema', () => {
    const file = join(dir, 'config.json');
    // The feature applies its own defaults later; validation adds none.
    const config = { language: 'en', guilds: { '1': {} }, llm_auto_reply: {} };
    writeFileSync(file, JSON.stringify(config));
    process.env.PLEIADES_CONFIG_FILE = file;
    expect(loadBotConfig('gopher')).toEqual(config);
  });

  it('rejects an unknown key and a block the bot does not accept, naming each', () => {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ comands: ['help'], backup_server: ['1'] }));
    process.env.PLEIADES_CONFIG_FILE = file;
    expect(() => loadBotConfig('konata')).toThrow(
      /Invalid config for konata at .*config\.json:\n.*comands.*backup_server/s,
    );
  });

  it('names the file when the config is missing, malformed or not an object', () => {
    process.env.PLEIADES_CONFIG_FILE = join(dir, 'missing.json');
    expect(() => loadBotConfig('konata')).toThrow(/konata from .*missing\.json/);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{');
    process.env.PLEIADES_CONFIG_FILE = bad;
    expect(() => loadBotConfig('konata')).toThrow(/bad\.json/);
    writeFileSync(bad, '[]');
    expect(() => loadBotConfig('konata')).toThrow(/Invalid config for konata/);
  });

  it('loads the bot .env without overriding variables the process already has', () => {
    const botDir = join(dir, 'src', 'bot', 'fixture');
    mkdirSync(botDir, { recursive: true });
    writeFileSync(
      join(botDir, '.env'),
      'PLEIADES_TEST_FROM_FILE="from file"\nPLEIADES_TEST_PRESET=from-file\n',
    );
    process.env.PLEIADES_TEST_PRESET = 'from-process';
    const cwd = process.cwd();
    try {
      process.chdir(dir);
      loadBotEnvFile('fixture');
      expect(process.env.PLEIADES_TEST_FROM_FILE).toBe('from file');
      expect(process.env.PLEIADES_TEST_PRESET).toBe('from-process');
    } finally {
      process.chdir(cwd);
      delete process.env.PLEIADES_TEST_FROM_FILE;
      delete process.env.PLEIADES_TEST_PRESET;
    }
  });

  it('treats a missing .env file as absent so process env alone can satisfy the schema', () => {
    expect(() => loadBotEnvFile('does-not-exist')).not.toThrow();
    const env = loadEnv({
      exitOnFailure: false,
      source: {
        TOKEN: 'valid-bot-token',
        CLIENT_ID: '123456789012345678',
        MONGO_URI: 'mongodb://db.internal:27017',
      },
    });
    expect(env.TOKEN).toBe('valid-bot-token');
  });

  it('reports PLEIADES_CONFIG_FILE only when it is set', () => {
    expect(configFileOverride()).toBeUndefined();
    process.env.PLEIADES_CONFIG_FILE = join(dir, 'config.json');
    expect(configFileOverride()).toBe(join(dir, 'config.json'));
  });

  it('reads a bot env without a .env from the process environment', () => {
    const saved = { TOKEN: process.env.TOKEN, CLIENT_ID: process.env.CLIENT_ID };
    process.env.TOKEN = 'process-bot-token';
    process.env.CLIENT_ID = '123456789012345678';
    try {
      expect(loadBotEnvFor('does-not-exist')).toMatchObject({ TOKEN: 'process-bot-token' });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
