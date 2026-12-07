/**
 * Composition test for usage recording: which recorder `BaseBot` binds and
 * what the usage plugin receives, per personality and `usage` block.
 */
/* eslint-disable import-x/first */
import { describe, expect, it, vi } from 'vitest';

import { buildInertClient } from '../../fixtures/discord/client-builder';
import { barrelStubs } from '../../fixtures/handler-barrel-stubs';
import type * as UsagePluginModule from '../../../src/plugins/usage/plugin';

vi.mock('@cmd', () => barrelStubs.cmd);
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);
vi.mock('../../../src/plugins/usage/plugin', async (importOriginal) => {
  const actual = await importOriginal<typeof UsagePluginModule>();
  return { createUsagePlugin: vi.fn(actual.createUsagePlugin) };
});

import { BufferedUsageRecorder, NOOP_USAGE_RECORDER } from '../../../src/application/usage';
import { Gopher } from '../../../src/bot/gopher/gopher';
import { Konata } from '../../../src/bot/konata/konata';
import { createUsagePlugin } from '../../../src/plugins/usage/plugin';
import { testEnv } from './fixtures';

const MONGO = { MONGO_URI: 'mongodb://127.0.0.1:1/test' };

const konata = (config: Record<string, unknown> = {}, env = MONGO): Konata =>
  new Konata(buildInertClient(), testEnv({ TOKEN: 'token', CLIENT_ID: 'konata-client', ...env }), {
    commands: [],
    ...config,
  });

describe('usage composition', () => {
  it('records with a database and publishes presence with a hub guild', () => {
    vi.mocked(createUsagePlugin).mockClear();
    const bot = konata({ usage: { hubGuildId: '123456789012345678' } });
    expect(bot.usageRecorder).toBeInstanceOf(BufferedUsageRecorder);
    expect(createUsagePlugin).toHaveBeenCalledWith({
      recorder: bot.usageRecorder,
      presence: {
        hubGuildId: '123456789012345678',
        botId: 'konata-client',
        botKey: expect.any(Function),
        usageEnabled: true,
        logDirAvailable: false,
      },
    });
  });

  it('publishes the personality key each composition root runs as', () => {
    vi.mocked(createUsagePlugin).mockClear();
    konata({ usage: { hubGuildId: '123456789012345678' } });
    const presence = vi.mocked(createUsagePlugin).mock.calls[0]?.[0].presence;
    expect(presence?.botKey()).toBe('konata');
  });

  it('binds the ignoring recorder when usage is off or there is no database', () => {
    vi.mocked(createUsagePlugin).mockClear();
    expect(konata({ usage: { enabled: false } }).usageRecorder).toBe(NOOP_USAGE_RECORDER);
    expect(konata({}, {} as typeof MONGO).usageRecorder).toBe(NOOP_USAGE_RECORDER);
    expect(createUsagePlugin).toHaveBeenLastCalledWith({
      recorder: undefined,
      presence: undefined,
    });
  });

  it('keeps personalities outside usage recording on the ignoring recorder', () => {
    const gopher = new Gopher(
      buildInertClient(),
      testEnv({ TOKEN: 'token', CLIENT_ID: 'gopher-client', ...MONGO }),
      { commands: ['help'] },
    );
    expect(gopher.usageRecorder).toBe(NOOP_USAGE_RECORDER);
  });

  it('refuses an invalid usage block', () => {
    expect(() => konata({ usage: { memberRetentionDays: 0 } })).toThrow();
  });
});
