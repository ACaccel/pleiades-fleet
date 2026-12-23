import { describe, expect, it, vi } from 'vitest';
import type * as Bootstrap from '../../../src/bot/bootstrap';

import { barrelStubs } from '../../fixtures/handler-barrel-stubs';
import { buildInertClient } from '../../fixtures/discord/client-builder';

import {
  bootstrapPersonality,
  DM_PARTIALS,
  GUILD_OBSERVER_INTENTS,
} from '../../../src/bot/bootstrap';
import { EnvLoadError, loadEnv } from '../../../src/core/config/env';
import { Tomori } from '../../../src/bot/tomori/tomori';
import '../../../src/bot/tomori/index';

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

describe('Tomori startup', () => {
  it('starts the observer personality with DM partials and builds Tomori', () => {
    expect(startupCalls).toHaveLength(1);
    const [options] = startupCalls[0]!;
    expect(options.name).toBe('tomori');
    expect(options.intents).toBe(GUILD_OBSERVER_INTENTS);
    expect(options.partials).toBe(DM_PARTIALS);

    const env = loadEnv({ exitOnFailure: false, source: SOURCE });
    expect(options.build(buildInertClient(), env, { commands: ['help'] } as never)).toBeInstanceOf(
      Tomori,
    );
  });

  it('requires a database, so startup fails without MONGO_URI', () => {
    const [options] = startupCalls[0]!;
    expect(options.env).toBeUndefined();
    const { MONGO_URI: _omitted, ...withoutDb } = SOURCE;

    expect(() => loadEnv({ exitOnFailure: false, source: withoutDb })).toThrow(EnvLoadError);
  });

  it('rejects an earthquake alert port without a key before building the bot', () => {
    expect(() =>
      loadEnv({ exitOnFailure: false, source: { ...SOURCE, EARTHQUAKE_ALERT_PORT: '8788' } }),
    ).toThrow(EnvLoadError);
  });
});
