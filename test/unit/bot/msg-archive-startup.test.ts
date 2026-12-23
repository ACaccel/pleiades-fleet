import { GatewayIntentBits } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type * as Bootstrap from '../../../src/bot/bootstrap';

import { barrelStubs } from '../../fixtures/handler-barrel-stubs';
import { buildInertClient } from '../../fixtures/discord/client-builder';

import { bootstrapPersonality, GUILD_OBSERVER_INTENTS } from '../../../src/bot/bootstrap';
import { EnvLoadError, loadEnv } from '../../../src/core/config/env';
import { MsgArchive } from '../../../src/bot/msg-archive/msg-archive';
import '../../../src/bot/msg-archive/index';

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

describe('MsgArchive startup', () => {
  it('observes the guild plus polls and builds MsgArchive', () => {
    expect(startupCalls).toHaveLength(1);
    const [options] = startupCalls[0]!;
    expect(options.name).toBe('msg-archive');
    expect(options.intents).toEqual([
      ...GUILD_OBSERVER_INTENTS,
      GatewayIntentBits.GuildMessagePolls,
    ]);

    const env = loadEnv({ exitOnFailure: false, source: SOURCE });
    const bot = options.build(buildInertClient(), env, { backup_server: [] } as never);
    expect(bot).toBeInstanceOf(MsgArchive);
  });

  it('requires a database, so startup fails without MONGO_URI', () => {
    const [options] = startupCalls[0]!;
    expect(options.env).toBeUndefined();
    const { MONGO_URI: _omitted, ...withoutDb } = SOURCE;

    expect(() => loadEnv({ exitOnFailure: false, source: withoutDb })).toThrow(EnvLoadError);
  });
});
