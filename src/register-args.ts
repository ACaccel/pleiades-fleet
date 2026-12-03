/**
 * Argument parsing for the slash-command registration CLI.
 *
 * The bot is a positional argument (`npm run register nijika`), which npm
 * passes through unchanged. Options reach the script only after npm's `--`
 * separator (`npm run register nijika -- --dry-run`): without it npm
 * consumes every option as its own configuration and passes on only the
 * values. Rather than guess what npm swallowed, such a run is refused with
 * the corrected command line. `-t`/`-b` remain accepted after `--`.
 *
 * Kept free of I/O (bots and npm flags are passed in) so it is unit
 * tested without `register.ts` running its `main()` on import.
 */
import { parseArgs } from 'node:util';

/** Options npm would consume when given before `--` (kebab-case CLI spelling). */
export const REGISTER_NPM_FLAGS = [
  't',
  'target',
  'b',
  'bot',
  'dev-guild',
  'dry-run',
  'keep-guild-commands',
  'cleanup-guild-commands',
] as const;

type RegisterNpmFlag = (typeof REGISTER_NPM_FLAGS)[number];

/** `npm_config_*` values npm set for {@link REGISTER_NPM_FLAGS}. */
export type RegisterNpmFlags = Readonly<Partial<Record<RegisterNpmFlag, string>>>;

export interface RegisterArgs {
  /** Target bot, or `undefined` to register every configured bot. */
  readonly bot: string | undefined;
  /** Guild for guild-scoped fast iteration; `undefined` registers globally. */
  readonly devGuild: string | undefined;
  readonly dryRun: boolean;
  readonly keepGuildCommands: boolean;
  readonly cleanupGuildCommands: boolean;
}

/** The input cannot be resolved to one unambiguous set of options. */
export class RegisterUsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RegisterUsageError';
  }
}

export const REGISTER_USAGE = [
  'Usage (options go after "--"):',
  '  npm run register                                          # every configured bot, global',
  '  npm run register <bot_name>                               # one bot, global',
  '  npm run register <bot_name> -- --dev-guild <guild_id>     # one bot, one guild, instant',
  '  npm run register [<bot_name>] -- --dry-run                # print command text only',
  '  npm run register [<bot_name>] -- --keep-guild-commands    # global, keep guild commands',
  '  npm run register [<bot_name>] -- --cleanup-guild-commands # only clear guild commands',
].join('\n');

/** Discord snowflakes are 17–20 decimal digits. */
const SNOWFLAKE_PATTERN = /^\d{17,20}$/;

const OPTIONS = {
  target: { type: 'string', short: 't' },
  bot: { type: 'string', short: 'b' },
  'dev-guild': { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
  'keep-guild-commands': { type: 'boolean', default: false },
  'cleanup-guild-commands': { type: 'boolean', default: false },
} as const;

const optionName = (flag: string): string => (flag.length === 1 ? `-${flag}` : `--${flag}`);

/**
 * Parse the CLI arguments.
 *
 * @param npmFlags - The `npm_config_*` values of {@link REGISTER_NPM_FLAGS}; any
 *   present means npm consumed an option given before `--`.
 * @throws {RegisterUsageError} for unknown, missing, conflicting or swallowed options.
 */
export const parseRegisterArgs = (
  argv: readonly string[],
  npmFlags: RegisterNpmFlags,
  knownBots: readonly string[],
): RegisterArgs => {
  // npm exports an empty or `false` value for an option it was told to disable.
  const swallowed = Object.entries(npmFlags)
    .filter(([, value]) => value !== undefined && value !== '' && value !== 'false')
    .map(([flag]) => flag);
  if (swallowed.length > 0) {
    throw new RegisterUsageError(
      `npm consumed ${swallowed.map(optionName).join(', ')}; put options after "--", ` +
        'for example: npm run register <bot_name> -- --dry-run',
    );
  }

  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error: unknown) {
    throw new RegisterUsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) {
    throw new RegisterUsageError(`Unexpected argument "${positionals[1]}"; name one bot.`);
  }

  const given = [positionals[0], values.target, values.bot].filter(
    (value): value is string => value !== undefined,
  );
  const distinct = [...new Set(given)];
  if (distinct.length > 1) {
    throw new RegisterUsageError(
      `Conflicting bot values: ${distinct.map((value) => `"${value}"`).join(' and ')}.`,
    );
  }
  const bot = distinct[0];
  if (bot !== undefined && !knownBots.includes(bot)) {
    const known = knownBots.length > 0 ? knownBots.join(', ') : '(none found)';
    throw new RegisterUsageError(`Unknown bot "${bot}". Known bots: ${known}.`);
  }
  const devGuild = values['dev-guild'];
  if (devGuild !== undefined && !SNOWFLAKE_PATTERN.test(devGuild)) {
    throw new RegisterUsageError(`Invalid --dev-guild "${devGuild}": expected a guild id.`);
  }

  const args: RegisterArgs = {
    bot,
    devGuild,
    dryRun: values['dry-run'],
    keepGuildCommands: values['keep-guild-commands'],
    cleanupGuildCommands: values['cleanup-guild-commands'],
  };
  if (args.devGuild !== undefined && args.bot === undefined) {
    throw new RegisterUsageError(
      '--dev-guild registers one bot; name it: npm run register <bot_name> -- --dev-guild <id>.',
    );
  }
  if (args.cleanupGuildCommands && args.devGuild !== undefined) {
    throw new RegisterUsageError('--cleanup-guild-commands cannot be combined with --dev-guild.');
  }
  if (args.cleanupGuildCommands && args.keepGuildCommands) {
    throw new RegisterUsageError(
      '--cleanup-guild-commands cannot be combined with --keep-guild-commands.',
    );
  }
  return args;
};
