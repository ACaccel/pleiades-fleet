/**
 * The register CLI end to end over fake dependencies: target selection,
 * global / dev-guild / dry-run / cleanup flows, failure isolation and usage
 * errors. Discord is a recording REST double.
 */
import { Routes } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import type { BotName } from '../../src/bot/config-schema';
import { runRegister, type RegisterDeps, type RegisterRest } from '../../src/register';

const scan = {
  known: ['gopher', 'konata', 'nijika'],
  configured: ['gopher', 'nijika'],
  skipped: [{ bot: 'konata', missing: ['.env'] }],
};

const fixture = (overrides: Partial<RegisterDeps> = {}) => {
  const put = vi.fn(async (_route: string, options?: { body?: unknown }) =>
    Array.isArray(options?.body) ? options.body : [],
  );
  const get = vi.fn(async () => [
    { id: '1', name: 'one' },
    { id: '2', name: 'two' },
  ]);
  const on = vi.fn();
  const rest = { put, get, on } as unknown as RegisterRest;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const createRest = vi.fn((_token: string) => rest);
  const loadConfig = vi.fn((_bot: BotName) => ({ commands: ['help'], language: 'en' as const }));
  const loadEnv = vi.fn((bot: BotName) => ({ TOKEN: `token-${bot}`, CLIENT_ID: `client-${bot}` }));
  const deps: RegisterDeps = {
    logger,
    scan: () => scan,
    configFile: undefined,
    loadConfig: loadConfig as unknown as RegisterDeps['loadConfig'],
    loadEnv,
    createRest,
    ...overrides,
  };
  const run = (argv: string[], npm: Record<string, string> = {}) => runRegister(argv, npm, deps);
  return { run, put, get, on, logger, createRest, loadConfig, loadEnv };
};

const errorText = (logger: { error: ReturnType<typeof vi.fn> }): string =>
  logger.error.mock.calls.map((call) => JSON.stringify(call)).join('\n');

describe('runRegister', () => {
  it('registers one bot globally, then clears its guild-scoped commands', async () => {
    const f = fixture();
    expect(await f.run(['-t', 'nijika'])).toBe(0);
    expect(f.createRest).toHaveBeenCalledWith('token-nijika');
    const routes = f.put.mock.calls.map(([route]) => route);
    expect(routes[0]).toBe(Routes.applicationCommands('client-nijika'));
    const body = f.put.mock.calls[0]?.[1]?.body as { name: string }[];
    expect(body.map((command) => command.name)).toEqual(['help', 'settings']);
    expect(routes.slice(1)).toEqual([
      Routes.applicationGuildCommands('client-nijika', '1'),
      Routes.applicationGuildCommands('client-nijika', '2'),
    ]);
    expect(f.on).toHaveBeenCalledWith('rateLimited', expect.any(Function));
  });

  it('keeps guild commands when asked', async () => {
    const f = fixture();
    expect(await f.run(['-t', 'gopher', '--keep-guild-commands'])).toBe(0);
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.get).not.toHaveBeenCalled();
  });

  it('registers on one dev guild only', async () => {
    const f = fixture();
    expect(await f.run(['-t', 'gopher', '--dev-guild', '123456789012345678'])).toBe(0);
    expect(f.put.mock.calls.map(([route]) => route)).toEqual([
      Routes.applicationGuildCommands('client-gopher', '123456789012345678'),
    ]);
  });

  it('only clears guild commands for --cleanup-guild-commands', async () => {
    const f = fixture();
    expect(await f.run(['-t', 'gopher', '--cleanup-guild-commands'])).toBe(0);
    expect(f.put.mock.calls.map(([, options]) => options?.body)).toEqual([[], []]);
  });

  it('builds command text without credentials or Discord on a dry run', async () => {
    const f = fixture();
    expect(await f.run(['-t', 'gopher', '--dry-run'])).toBe(0);
    expect(f.loadEnv).not.toHaveBeenCalled();
    expect(f.createRest).not.toHaveBeenCalled();
    expect(f.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'help' }),
      'resolved command',
    );
  });

  it('registers every configured bot, isolating a failure, and exits 1', async () => {
    const f = fixture();
    f.loadConfig.mockImplementationOnce(() => {
      throw new Error('Invalid config for gopher');
    });
    expect(await f.run([])).toBe(1);
    expect(f.logger.warn).toHaveBeenCalledWith(
      { skipped: ['konata (missing .env)'] },
      'Skipping bots without config.json and .env.',
    );
    expect(f.createRest).toHaveBeenCalledWith('token-nijika');
    expect(errorText(f.logger)).toContain('Invalid config for gopher');
  });

  it('logs a failed guild cleanup and carries on', async () => {
    const f = fixture();
    f.put.mockImplementation(async (route: string) => {
      if (route === Routes.applicationGuildCommands('client-gopher', '1')) {
        throw new Error('Missing Access');
      }
      return [];
    });
    expect(await f.run(['-t', 'gopher'])).toBe(0);
    expect(errorText(f.logger)).toContain('Failed to clear commands for guild.');
    expect(f.put).toHaveBeenCalledTimes(3);
  });

  it('refuses a bot with no commands', async () => {
    const f = fixture();
    f.loadConfig.mockReturnValue({ commands: [], language: 'en' });
    expect(await f.run(['-t', 'gopher'])).toBe(1);
    expect(errorText(f.logger)).toContain('No commands defined for gopher');
  });

  it.each([
    [['--nope'], {}, /Unknown option/],
    [['nijika'], { t: 'true' }, /npm consumed -t/],
  ])('prints usage for %j', async (argv, npm, message) => {
    const f = fixture();
    expect(await f.run(argv, npm)).toBe(1);
    expect(errorText(f.logger)).toMatch(message);
    expect(errorText(f.logger)).toContain('npm run register -- -t <bot_name>');
  });

  it('requires a target when PLEIADES_CONFIG_FILE names one config', async () => {
    const f = fixture({ configFile: '/etc/pleiades/nijika/config.json' });
    expect(await f.run([])).toBe(1);
    expect(errorText(f.logger)).toContain('PLEIADES_CONFIG_FILE');
    expect(await f.run(['-t', 'nijika'])).toBe(0);
  });

  it('fails when no bot is configured', async () => {
    const f = fixture({ scan: () => ({ known: [], configured: [], skipped: [] }) });
    expect(await f.run([])).toBe(1);
    expect(errorText(f.logger)).toContain('No configured bots');
  });

  it('refuses a directory without a config schema', async () => {
    const f = fixture({ scan: () => ({ known: ['stray'], configured: ['stray'], skipped: [] }) });
    expect(await f.run([])).toBe(1);
    expect(errorText(f.logger)).toContain('stray has no config schema');
  });
});
