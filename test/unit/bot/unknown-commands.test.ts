/**
 * A misspelled or retired name in `config.commands` used to be skipped
 * silently, leaving members with "command not found". Construction now
 * refuses it before the bot logs in.
 */
/* eslint-disable import-x/first */
import { describe, expect, it, vi } from 'vitest';

import { barrelStubs } from '../../fixtures/handler-barrel-stubs';

vi.mock('@cmd', () => ({
  ...barrelStubs.cmd,
  getSlashCommandClass: (name: string): unknown =>
    ['help', 'settings', 'ban_user'].includes(name) ? class {} : undefined,
}));
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);

import { BaseBot, type Config } from '../../../src/bot/index';
import { buildInertClient } from '../../fixtures/discord/client-builder';
import { testEnv } from './fixtures';

class MinimalBot extends BaseBot<Config> {}

const client = buildInertClient();

describe('BaseBot construction checks', () => {
  it('refuses thread moderation on a bot without MONGO_URI', () => {
    const config = { thread_moderation: { enabled: true } } as Config;
    expect(() => new MinimalBot(client, testEnv(), config)).toThrow(
      'thread_moderation.enabled requires MONGO_URI',
    );
    expect(
      () => new MinimalBot(client, testEnv({ MONGO_URI: 'mongodb://localhost' }), config),
    ).not.toThrow();
  });
});

describe('BaseBot config.commands validation', () => {
  it.each(['settings', 'ban_user'])(
    'rejects %s on personalities without a settings service',
    (name) => {
      expect(
        () =>
          new MinimalBot(client, testEnv({ TOKEN: 't', CLIENT_ID: 'bot-1' }), {
            commands: [name],
          }),
      ).toThrow(
        `config.commands: ${name} needs server settings, available only on tomori and nijika`,
      );
    },
  );

  it('accepts known command names', () => {
    expect(
      () =>
        new MinimalBot(client, testEnv({ TOKEN: 't', CLIENT_ID: 'bot-1' }), { commands: ['help'] }),
    ).not.toThrow();
  });

  it('refuses unknown command names, listing each one', () => {
    expect(
      () =>
        new MinimalBot(client, testEnv({ TOKEN: 't', CLIENT_ID: 'bot-1' }), {
          commands: ['help', 'typo', 'gone'],
        }),
    ).toThrow('Unknown command(s) in config.commands: typo, gone');
  });
});
