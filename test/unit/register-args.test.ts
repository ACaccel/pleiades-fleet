import { describe, expect, it } from 'vitest';

import { parseRegisterArgs, REGISTER_USAGE, RegisterUsageError } from '../../src/register-args';

const BOTS = ['gopher', 'nijika', 'tomori'];
const parse = (argv: string[], npm: Record<string, string> = {}) =>
  parseRegisterArgs(argv, npm, BOTS);

describe('parseRegisterArgs', () => {
  it('defaults to every bot, globally', () => {
    expect(parse([])).toEqual({
      bot: undefined,
      devGuild: undefined,
      dryRun: false,
      keepGuildCommands: false,
      cleanupGuildCommands: false,
    });
  });

  it.each([
    [['nijika'], 'nijika'],
    [['tomori', '-t', 'tomori'], 'tomori'],
    [['-t', 'nijika'], 'nijika'],
    [['--target=tomori'], 'tomori'],
    [['-b', 'gopher'], 'gopher'],
    [['--bot', 'nijika', '-t', 'nijika'], 'nijika'],
  ])('reads the bot from %j', (argv, bot) => {
    expect(parse(argv).bot).toBe(bot);
  });

  it('reads the boolean options and a dev guild', () => {
    expect(parse(['nijika', '--dev-guild', '123456789012345678', '--dry-run'])).toMatchObject({
      bot: 'nijika',
      devGuild: '123456789012345678',
      dryRun: true,
    });
    expect(parse(['--keep-guild-commands']).keepGuildCommands).toBe(true);
    expect(parse(['--cleanup-guild-commands']).cleanupGuildCommands).toBe(true);
  });

  it.each([
    [['--typo'], /Unknown option/],
    [['-t'], /argument missing/],
    [['nijika', 'tomori'], /Unexpected argument "tomori"; name one bot/],
    [['nobody'], /Unknown bot "nobody"/],
    [['nijika', '-t', 'tomori'], /Conflicting bot values: "nijika" and "tomori"/],
    [['-t', 'nobody'], /Unknown bot "nobody". Known bots: gopher, nijika, tomori/],
    [['-t', 'nijika', '-b', 'tomori'], /Conflicting bot values/],
    [['-t', 'nijika', '--dev-guild', 'abc'], /Invalid --dev-guild "abc"/],
    [['--dev-guild', '123456789012345678'], /registers one bot/],
    [
      ['-t', 'nijika', '--dev-guild', '123456789012345678', '--cleanup-guild-commands'],
      /--dev-guild/,
    ],
    [['--cleanup-guild-commands', '--keep-guild-commands'], /--keep-guild-commands/],
  ])('rejects %j', (argv, message) => {
    expect(() => parse(argv)).toThrow(RegisterUsageError);
    expect(() => parse(argv)).toThrow(message);
  });

  it('refuses options npm consumed before "--", naming them', () => {
    expect(() => parse(['nijika'], { t: 'true', 'dry-run': 'true' })).toThrow(
      /npm consumed -t, --dry-run; put options after "--"/,
    );
  });

  it('ignores npm flags that npm reports as disabled', () => {
    expect(parse([], { 'dry-run': '', 'keep-guild-commands': 'false' }).dryRun).toBe(false);
  });

  it('documents the positional bot and the separator form', () => {
    expect(REGISTER_USAGE).toContain('npm run register <bot_name>');
    expect(REGISTER_USAGE).toContain('npm run register [<bot_name>] -- --dry-run');
  });
});
