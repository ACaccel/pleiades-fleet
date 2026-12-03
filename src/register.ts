/**
 * Slash-command registration CLI. Usage: `REGISTER_USAGE` in
 * `register-args.ts` and `docs/ops/local-setup.md`; options follow npm's `--`.
 *
 * Registration is global by default, because one
 * `Routes.applicationCommands` PUT covers every current and future guild.
 * Global propagation can take up to an hour, so `--dev-guild <id>` registers
 * on one guild for instant iteration.
 *
 * A global run also clears guild-scoped registrations from every guild, so a
 * stale one (e.g. from a `--dev-guild` run) cannot shadow or duplicate the
 * global command; `--keep-guild-commands` skips that step when guild-scoped
 * commands are intentional.
 *
 * Without `-t`, every bot under `src/bot/` with both `config.json` and `.env`
 * is registered in turn. One bot failing does not stop the rest; the process
 * exits 1 after a per-bot summary if any failed. Configs load and validate
 * exactly as the bot loads them (`bot-files.ts`, honouring
 * `PLEIADES_CONFIG_FILE` for a single target), and command text is localised
 * to the bot's `language`. Discord's REST client queues requests under its
 * rate limits; the CLI adds no pacing of its own.
 */
import { REST, Routes } from 'discord.js';
import path from 'path';

import { createBootstrapLogger, readNpmConfigFlags } from '@core/config';
import { createDefaultTranslator } from '@core/i18n';
import type { Logger } from '@core/logger';

import { configFileOverride, loadBotConfig, loadBotEnvFor } from './bot/bot-files';
import { isBotName, type BotConfig, type BotName } from './bot/config-schema';
import { commandsForBot } from './bot/default-commands';
import { resolveLocalesDir } from './bot/locales-dir';
import {
  parseRegisterArgs,
  REGISTER_NPM_FLAGS,
  REGISTER_USAGE,
  RegisterUsageError,
  type RegisterArgs,
  type RegisterNpmFlags,
} from './register-args';
import { runForEachBot, scanBotDirectories, type BotDirectoryScan } from './register-batch';
import { buildCommandsFromConfig } from './register-commands';
import { fetchAllUserGuilds } from './register-guilds';
import { toError } from './core/errors';

/** The REST calls the CLI makes; discord.js's `REST` satisfies it. */
export type RegisterRest = Pick<REST, 'put' | 'get' | 'on'>;

export interface RegisterDeps {
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly scan: () => BotDirectoryScan;
  /** `PLEIADES_CONFIG_FILE`, which names a single bot's config. */
  readonly configFile: string | undefined;
  readonly loadConfig: <B extends BotName>(bot: B) => BotConfig<B>;
  readonly loadEnv: (bot: BotName) => { readonly TOKEN: string; readonly CLIENT_ID: string };
  readonly createRest: (token: string) => RegisterRest;
}

interface BotRegistration {
  readonly bot: BotName;
  readonly token: string;
  readonly clientId: string;
  readonly body: ReturnType<typeof buildCommandsFromConfig>;
  readonly language: string | undefined;
}

/**
 * Load one bot's credentials, config and localized command bodies.
 *
 * @throws {Error} on an invalid config or env, or no command to register.
 */
const prepare = async (
  bot: BotName,
  args: RegisterArgs,
  deps: RegisterDeps,
): Promise<BotRegistration> => {
  const config = deps.loadConfig(bot);
  const commands = commandsForBot(bot, config.commands);
  if (commands.length === 0) throw new Error(`No commands defined for ${bot}.`);
  const translator = await createDefaultTranslator({
    localesDir: resolveLocalesDir(),
    fallbackLocale: config.language,
  });
  const body = buildCommandsFromConfig(commands, translator, config, deps.logger);
  if (body.length === 0 && !args.cleanupGuildCommands) {
    throw new Error(`No commands to register for ${bot} (after filtering).`);
  }
  // Dry runs need no credentials.
  const env = args.dryRun ? { TOKEN: '', CLIENT_ID: '' } : deps.loadEnv(bot);
  return { bot, token: env.TOKEN, clientId: env.CLIENT_ID, body, language: config.language };
};

/**
 * PUT an empty command list to every guild the bot is in, so a leftover
 * guild-scoped registration cannot override the global one there.
 */
const clearGuildCommands = async (
  rest: RegisterRest,
  clientId: string,
  logger: RegisterDeps['logger'],
): Promise<void> => {
  const guilds = await fetchAllUserGuilds(rest as REST);
  logger.info(
    { guildCount: guilds.length },
    'Clearing guild-scoped commands so the global set is authoritative in every guild.',
  );
  for (const guild of guilds) {
    try {
      await rest.put(Routes.applicationGuildCommands(clientId, guild.id), { body: [] });
      logger.info({ guildName: guild.name, guildId: guild.id }, 'Cleared guild commands.');
    } catch (err: unknown) {
      logger.error({ guildId: guild.id, err: toError(err) }, 'Failed to clear commands for guild.');
    }
  }
};

const registerBot = async (bot: BotName, args: RegisterArgs, deps: RegisterDeps): Promise<void> => {
  const { logger } = deps;
  const target = await prepare(bot, args, deps);
  if (args.dryRun) {
    logger.info(
      { target: bot, count: target.body.length, language: target.language ?? '(default)' },
      'Dry run — built command JSON locally; nothing registered with Discord.',
    );
    for (const command of target.body) {
      const c = command as { name?: string; description?: string };
      logger.info({ command: c.name, description: c.description }, 'resolved command');
    }
    return;
  }

  const rest = deps.createRest(target.token);
  rest.on('rateLimited', (info) => {
    logger.warn(
      { route: info.route, timeoutMs: info.timeToReset, global: info.global },
      'Discord REST rate limit hit.',
    );
  });

  if (args.cleanupGuildCommands) {
    await clearGuildCommands(rest, target.clientId, logger);
    logger.info({ target: bot }, 'Cleanup done.');
    return;
  }
  if (args.devGuild !== undefined) {
    logger.info(
      { target: bot, count: target.body.length, scope: 'guild', guildId: args.devGuild },
      'Registering commands to dev guild (guild-scoped — instant propagation).',
    );
    const res = (await rest.put(Routes.applicationGuildCommands(target.clientId, args.devGuild), {
      body: target.body,
    })) as unknown[];
    logger.info(
      { count: res.length, guildId: args.devGuild },
      'Successfully registered dev-guild command(s).',
    );
    return;
  }

  logger.info(
    { target: bot, count: target.body.length, scope: 'global' },
    'Registering commands GLOBALLY (visible in every guild after Discord propagation, typically minutes).',
  );
  const res = (await rest.put(Routes.applicationCommands(target.clientId), {
    body: target.body,
  })) as unknown[];
  logger.info({ target: bot, count: res.length }, 'Successfully registered global command(s).');
  if (args.keepGuildCommands) {
    logger.info('Skipping guild-scoped command cleanup (--keep-guild-commands).');
    return;
  }
  await clearGuildCommands(rest, target.clientId, logger);
};

/** The bots this run covers: the named one, or every configured bot. */
const selectTargets = (
  args: RegisterArgs,
  scan: BotDirectoryScan,
  deps: RegisterDeps,
): readonly string[] => {
  if (args.bot !== undefined) return [args.bot];
  if (deps.configFile !== undefined) {
    throw new RegisterUsageError(
      'PLEIADES_CONFIG_FILE names one bot’s config; name the bot: npm run register <bot_name>.',
    );
  }
  if (scan.skipped.length > 0) {
    deps.logger.warn(
      { skipped: scan.skipped.map((s) => `${s.bot} (missing ${s.missing.join(', ')})`) },
      'Skipping bots without config.json and .env.',
    );
  }
  deps.logger.info(
    { bots: scan.configured },
    'No target bot given; registering every configured bot.',
  );
  return scan.configured;
};

/**
 * Run the CLI and return its exit code.
 *
 * Log fields name the bot `target`, not `bot`: the pretty console format
 * hides `bot` (a process-wide binding in a running bot), which would leave
 * an all-bots run's lines unattributed.
 */
export const runRegister = async (
  argv: readonly string[],
  npmFlags: RegisterNpmFlags,
  deps: RegisterDeps,
): Promise<0 | 1> => {
  const { logger } = deps;
  const scan = deps.scan();
  let args: RegisterArgs;
  let targets: readonly string[];
  try {
    args = parseRegisterArgs(argv, npmFlags, scan.known);
    targets = selectTargets(args, scan, deps);
  } catch (err: unknown) {
    if (!(err instanceof RegisterUsageError)) throw err;
    logger.error(`${err.message}\n${REGISTER_USAGE}`);
    return 1;
  }
  if (targets.length === 0) {
    logger.error('No configured bots found to register.');
    return 1;
  }

  const { outcomes, exitCode } = await runForEachBot(
    targets,
    (bot) => {
      if (!isBotName(bot)) throw new Error(`${bot} has no config schema.`);
      return registerBot(bot, args, deps);
    },
    (bot, err) => logger.error({ target: bot, err }, 'Register CLI failed for bot.'),
  );
  for (const outcome of outcomes) {
    if (outcome.ok) logger.info({ target: outcome.bot, result: 'ok' }, 'Register summary.');
    else {
      logger.error(
        { target: outcome.bot, result: 'failed', reason: outcome.error.message },
        'Register summary.',
      );
    }
  }
  return exitCode;
};

if (require.main === module) {
  // The register CLI runs outside any bot, so it logs to the console only
  // (`fileRouter: false`) and creates no `logs/<bot>/` tree.
  const logger = createBootstrapLogger({ component: 'register' }, { fileRouter: false });
  runRegister(process.argv.slice(2), readNpmConfigFlags(REGISTER_NPM_FLAGS), {
    logger,
    scan: () => scanBotDirectories(path.resolve(__dirname, 'bot')),
    configFile: configFileOverride(),
    loadConfig: loadBotConfig,
    loadEnv: loadBotEnvFor,
    createRest: (token) => new REST({ version: '10' }).setToken(token),
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      logger.error({ err: toError(err) }, 'Register CLI failed.');
      process.exitCode = 1;
    });
}
