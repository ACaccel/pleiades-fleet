import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BOT_NAMES,
  CONFIG_BLOCKS,
  botConfigSchema,
  parseBotConfig,
  type BotName,
} from '../../../src/bot/config-schema';

const BOT_ROOT = resolve('src/bot');

/**
 * Example files use readable placeholders such as `YOUR_GUILD_ID`; the
 * schemas require real snowflakes, so each placeholder ID becomes one.
 */
const withSyntheticIds = (text: string): unknown =>
  JSON.parse(text.replace(/"YOUR_[A-Z0-9_]*ID"/g, '"100000000000000001"'));

describe('bot config schema', () => {
  it('covers exactly the bot personalities under src/bot', () => {
    const bots = readdirSync(BOT_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(bots).toEqual([...BOT_NAMES]);
  });

  it.each(BOT_NAMES)('accepts the committed %s config.example.json', (bot) => {
    const text = readFileSync(join(BOT_ROOT, bot, 'config.example.json'), 'utf8');
    const result = botConfigSchema(bot).safeParse(withSyntheticIds(text));
    expect(result.success ? [] : result.error.issues).toEqual([]);
  });

  it('accepts the base fields on every bot and rejects unknown keys', () => {
    for (const bot of BOT_NAMES) {
      const base = { admin: ['1'], language: 'en', timeZone: 'Asia/Taipei', commands: ['help'] };
      const required = bot === 'msg-archive' ? { backup_server: ['1'] } : {};
      expect(botConfigSchema(bot).safeParse({ ...base, ...required }).success).toBe(true);
      expect(botConfigSchema(bot).safeParse({ ...required, typo: true }).success).toBe(false);
    }
  });

  it('rejects the retired guilds.<id>.roles map', () => {
    const guild = { channels: { debug: '1' } };
    expect(botConfigSchema('nijika').safeParse({ guilds: { '1': guild } }).success).toBe(true);
    expect(
      botConfigSchema('nijika').safeParse({
        guilds: { '1': { ...guild, roles: { earthquake: '2' } } },
      }).success,
    ).toBe(false);
  });

  it('accepts each block only on the bots registered for it', () => {
    for (const [key, block] of Object.entries(CONFIG_BLOCKS)) {
      for (const bot of BOT_NAMES) {
        const accepted = (block.bots as readonly BotName[]).includes(bot);
        const shape = botConfigSchema(bot).shape as Record<string, unknown>;
        expect(key in shape, `${key} on ${bot}`).toBe(accepted);
      }
    }
  });

  it('requires backup_server on msg-archive', () => {
    expect(botConfigSchema('msg-archive').safeParse({}).success).toBe(false);
  });

  it.each([
    ['an unsupported language', { language: 'fr' }],
    ['an unknown time zone', { timeZone: 'Mars/Olympus' }],
    ['a malformed guild block', { guilds: { '1': { channel: {} } } }],
    ['a malformed feature block', { thread_moderation: { enabled: 'yes' } }],
  ])('rejects %s', (_case, config) => {
    expect(botConfigSchema('nijika').safeParse(config).success).toBe(false);
  });

  it('checks archive_policy with the guild IDs supplied by backup_server', () => {
    const schema = botConfigSchema('msg-archive');
    expect(schema.safeParse({ backup_server: ['1'], archive_policy: { bots: [] } }).success).toBe(
      true,
    );
    expect(schema.safeParse({ backup_server: ['1'], archive_policy: { other: 1 } }).success).toBe(
      false,
    );
  });

  it('names the bot, the file and every problem in the error', () => {
    expect(() => parseBotConfig('gopher', { language: 'fr', ai: {} }, '/etc/x.json')).toThrow(
      /Invalid config for gopher at \/etc\/x\.json:\n[^]*"ai"[^]*language/,
    );
    const config = { commands: ['help'] };
    expect(parseBotConfig('gopher', config, 'x')).toBe(config);
  });

  describe('disabled_command_routes', () => {
    const accepts = (commands: string[], routes: string[]) =>
      botConfigSchema('tomori').safeParse({ commands, disabled_command_routes: routes }).success;

    it('accepts routes of listed grouped commands, grouped or not', () => {
      expect(accepts(['fun', 'role'], ['fun gay', 'role temp create'])).toBe(true);
      expect(accepts(['fun'], [])).toBe(true);
    });

    it.each([
      ['a command not in commands', ['help'], ['fun gay']],
      ['an unknown route', ['fun'], ['fun dance']],
      ['a group without its route', ['role'], ['role temp']],
      ['a command without groups', ['help'], ['help command']],
      ['a malformed entry', ['fun'], ['/fun gay']],
      ['a bare command', ['fun'], ['fun']],
    ])('rejects %s', (_label, commands, routes) => {
      expect(accepts(commands, routes)).toBe(false);
    });

    it('names the entry that matches no route', () => {
      expect(() =>
        parseBotConfig(
          'nijika',
          { commands: ['fun'], disabled_command_routes: ['fun dance'] },
          'x',
        ),
      ).toThrow(/"fun dance" is not a route of a grouped command listed in `commands`/);
    });
  });
});
