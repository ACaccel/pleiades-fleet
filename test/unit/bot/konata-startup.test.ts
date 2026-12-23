import { describe, expect, it, vi } from 'vitest';
import type * as Bootstrap from '../../../src/bot/bootstrap';

import { barrelStubs } from '../../fixtures/handler-barrel-stubs';
import { buildInertClient } from '../../fixtures/discord/client-builder';

import { bootstrapPersonality, MESSAGE_BOT_INTENTS } from '../../../src/bot/bootstrap';
import { EnvLoadError, loadEnv } from '../../../src/core/config/env';
import { Konata } from '../../../src/bot/konata/konata';
import '../../../src/bot/konata/index';

vi.mock('@cmd', () => barrelStubs.cmd);
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);
vi.mock('../../../src/bot/bootstrap', async (original) => ({
  ...(await original<typeof Bootstrap>()),
  bootstrapPersonality: vi.fn(),
}));

// The entry point calls bootstrapPersonality on import; capture it before
// Vitest clears mock history ahead of the first test.
const startupCalls = [...vi.mocked(bootstrapPersonality).mock.calls];

const SOURCE = {
  TOKEN: 'valid-bot-token',
  CLIENT_ID: '123456789012345678',
  MONGO_URI: 'mongodb://db.example.com:27017',
};

describe('Konata startup', () => {
  it('starts the message personality and builds Konata with the relay off', () => {
    expect(startupCalls).toHaveLength(1);
    const [options] = startupCalls[0]!;
    expect(options.name).toBe('konata');
    expect(options.intents).toBe(MESSAGE_BOT_INTENTS);
    expect(options.partials).toBeUndefined();

    const env = loadEnv({ exitOnFailure: false, source: SOURCE });
    expect(env.NOTIFY_API_PORT).toBeUndefined();
    expect(options.build(buildInertClient(), env, { commands: ['help'] } as never)).toBeInstanceOf(
      Konata,
    );
  });

  it('builds Konata with the relay port and key from the environment', () => {
    const [options] = startupCalls[0]!;
    const env = loadEnv({
      exitOnFailure: false,
      source: { ...SOURCE, NOTIFY_API_PORT: '8787', NOTIFY_API_KEY: 'k'.repeat(32) },
    });

    expect(options.build(buildInertClient(), env, { commands: ['help'] } as never)).toBeInstanceOf(
      Konata,
    );
  });

  it('rejects a relay port without a key before building the bot', () => {
    expect(() =>
      loadEnv({ exitOnFailure: false, source: { ...SOURCE, NOTIFY_API_PORT: '8787' } }),
    ).toThrow(EnvLoadError);
  });
});
