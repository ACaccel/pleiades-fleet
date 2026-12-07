/**
 * `BaseBot` stand-ins for handler-layer tests.
 *
 * A handler receives the whole `BaseBot` but reads a handful of fields
 * off it — usually `translator`, `logger`, and one of `config` /
 * `getGuildInfo` / `getRepos`. Building that by hand meant an
 * `as unknown as BaseBot` cast in every handler test file, each with a
 * slightly different logger stub.
 *
 * {@link buildFakeBot} owns the single cast. Call sites pass only the
 * fields their handler actually reads, which doubles as documentation
 * of the handler's real dependency surface.
 */
import type { Channel } from 'discord.js';

import type { BaseBot } from '../../../src/bot';
import { NOOP_USAGE_RECORDER } from '../../../src/application/usage';
import type { TranslationParams, Translator } from '../../../src/core/i18n';
import { buildGuildRegistry } from '../guild-registry';
import { echoTranslator, spyLogger, type SpyLogger } from '../runtime';

/**
 * Translator stub that appends the interpolation params, so a test can
 * assert a placeholder was actually supplied a value. `separator`
 * exists because different suites already assert against `:` or `|`.
 */
export const echoTranslatorWithParams = (separator = ':'): Translator => ({
  ...echoTranslator(),
  t: (key, params) => (params === undefined ? key : `${key}${separator}${JSON.stringify(params)}`),
});

/**
 * Build a `BaseBot` stand-in carrying `fields` plus a default echo
 * translator and a spy logger.
 *
 * `fields` is deliberately an open record: the point of the fixture is
 * to satisfy whatever narrow slice of `BaseBot` a handler reads, and
 * pinning it to `Partial<BaseBot>` would demand real `discord.js`
 * values the stubs neither have nor need. Pass `translator` to override
 * the default; `t` translates through whichever translator the bot holds,
 * and the logger is always the returned spy.
 */
export const buildFakeBot = (
  fields: Readonly<Record<string, unknown>> = {},
): { readonly bot: BaseBot; readonly logger: SpyLogger } => {
  const logger = spyLogger();
  const bot: Record<string, unknown> & { translator: Translator } = {
    translator: echoTranslator(),
    usageRecorder: NOOP_USAGE_RECORDER,
    ...fields,
    logger,
    requireLogger: () => logger,
  };
  // Reads the translator at call time, so a test may swap it after building.
  bot['t'] ??= (key: string, params?: TranslationParams) => bot.translator.t(key, params);
  return { logger, bot: bot as unknown as BaseBot };
};

/**
 * The `getRepos` / `guildRegistry` pair a handler reads for one guild:
 * `repos` for `guildId` and nothing for any other id. Spread it into
 * {@link buildFakeBot} fields. `repos: undefined` models a guild with no
 * database hookup; `channels` answers the registry's configured channels.
 */
export const guildScopedRepos = (
  guildId: string,
  repos: unknown,
  channels?: (guildId: string, name: string) => Channel | undefined,
): Pick<Record<string, unknown>, 'getRepos' | 'guildRegistry'> => {
  const scoped = (id: string): unknown => (id === guildId ? repos : undefined);
  return {
    getRepos: scoped,
    guildRegistry: buildGuildRegistry({ repos: scoped, guildIds: [guildId], channels }),
  };
};
