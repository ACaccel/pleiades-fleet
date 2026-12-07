/**
 * AutoReplyPlugin — Discord `messageCreate` subscriber that drives the
 * auto-reply behaviour as a self-contained plugin.
 *
 * Behaviours (bot authors are ignored so two bots running this plugin
 * never feedback-loop each other):
 *   - DB-backed reply lookup via `ReplyRepo.findByInput`; random pick
 *     when multiple replies match the same input.
 *   - A random entry from the guild's `random` pool at the configured
 *     probability.
 *   - `長髮男` regex reply.
 *   - `<count>d<sides>` dice expression with 1 ≤ count ≤ 100 and
 *     1 ≤ sides ≤ 2^30.
 *
 * Each reply sent counts as an `auto_reply:<kind>` use by the author.
 *
 * The operator config is parsed once and captured in the factory closure
 * (mirrors `createSocialLinkPreviewPlugin`); {@link GuildRegistry} is
 * resolved once in `init`, so a message event costs no container lookup.
 */
import { areAutoRepliesSuppressed } from '../../infra/discord/suppressed-auto-replies';
import { TOKENS } from '../../bot/tokens';
import type { GuildRegistry } from '../../bot/guild-registry';
import { bindTranslator, type BoundTranslate } from '../../core/i18n';
import type { Logger } from '../../core/logger';
import type { Plugin } from '../../core/plugin';
import { requireCapture } from '../../core/regex-capture';
import { parseAutoReplyConfig } from './config';
import type { GuildSettingsRuntime } from '../../core/guild-settings';
import { ancestorChannelIdsOf } from '../../infra/discord';
import { ReplyCooldown } from './cooldown';
import { toError } from '../../core/errors';
import type { UsageFeature, UsageRecorder } from '../../application/usage';

const PLUGIN_ID = 'auto-reply';

// i18n-ignore: trigger-matching keyword/regex, not user-facing prose.
const LONG_HAIR_REGEX = /長髮男(?=\s|$)/;
const DICE_REGEX = /^(\d+)d(\d+)$/;
const DICE_MAX_COUNT = 100;
const DICE_MAX_SIDES = 2 ** 30;

/** Roll dice; `null` when the input is not a dice expression. */
export const rollDice = (msg: string, t: BoundTranslate): string | null => {
  const match = DICE_REGEX.exec(msg);
  if (match === null) return null;
  const count = Number.parseInt(requireCapture(match, 1), 10);
  const sides = Number.parseInt(requireCapture(match, 2), 10);
  if (count <= 0 || count > DICE_MAX_COUNT || sides <= 0 || sides > DICE_MAX_SIDES) {
    return t('replies:auto_reply.dice_out_of_range', {
      maxCount: DICE_MAX_COUNT,
      maxSides: '2^30',
    });
  }
  const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
  return `🎲 ${count}d${sides}: [${rolls.join(', ')}]`;
};

/** Where a reply comes from: keyword entries for `input`, or the random pool. */
type ReplySource =
  { readonly kind: 'keyword'; readonly input: string } | { readonly kind: 'random' };

/**
 * A reply from the per-guild ReplyRepo: one keyword entry answering the
 * message (uniformly random when several match), or one entry of the
 * random pool; `null` when there is none. Repo failures propagate; the
 * caller is expected to catch and log.
 */
const lookupReply = async (
  registry: GuildRegistry,
  guildId: string,
  source: ReplySource,
): Promise<string | null> => {
  const repos = registry.getRepos(guildId);
  if (repos === undefined) return null;
  if (source.kind === 'random') {
    const sampled = await repos.reply.sampleRandom();
    if (!sampled.ok) throw sampled.error;
    return sampled.value?.reply ?? null;
  }
  // An `err` is re-thrown so `safeLookup` catches it, logs through the
  // structured logger, and continues with the static behaviours.
  const result = await repos.reply.findByInput(source.input);
  if (!result.ok) throw result.error;
  const results = result.value;
  if (results.length === 0) return null;
  const pick = results[Math.floor(Math.random() * results.length)];
  return pick?.reply ?? null;
};

const safeLookup = async (
  registry: GuildRegistry,
  guildId: string,
  source: ReplySource,
  logger: Logger,
): Promise<string | null> => {
  try {
    return await lookupReply(registry, guildId, source);
  } catch (err: unknown) {
    logger.error(
      { err: toError(err), guildId, context: source.kind },
      'auto-reply: reply lookup threw; continuing with static behaviours',
    );
    return null;
  }
};

export const createAutoReplyPlugin = (
  rawConfig?: unknown,
  settings?: GuildSettingsRuntime,
): Plugin => {
  const config = parseAutoReplyConfig(rawConfig);
  const cooldown = new ReplyCooldown();
  let resolvedRegistry: GuildRegistry | undefined;
  let usage: UsageRecorder | undefined;
  /** See the `init` contract in `core/plugin/types.ts`: unreachable. */
  const registryOf = (): GuildRegistry => {
    if (resolvedRegistry === undefined) {
      throw new TypeError('auto-reply: event dispatched before init resolved the registry');
    }
    return resolvedRegistry;
  };

  return {
    id: PLUGIN_ID,

    async init(ctx): Promise<void> {
      resolvedRegistry = ctx.resolve(TOKENS.GuildRegistry);
      usage = ctx.resolve(TOKENS.UsageRecorder);
    },

    async onShutdown(): Promise<void> {
      cooldown.clear();
    },

    events: {
      messageCreate: async (ctx, message): Promise<void> => {
        if (message.author.bot || areAutoRepliesSuppressed(message)) return;
        const registry = registryOf();
        // Logger is already bound to `{ plugin: 'auto-reply' }` by the host.
        const logger = ctx.logger;
        const t = ctx.translator;

        if (!message.channel.isSendable()) return;
        if (message.guildId === null) return;
        const guildId = message.guildId;
        const snapshot = settings?.get(guildId);
        if (
          settings !== undefined &&
          (snapshot === undefined ||
            !settings.isEnabled(
              guildId,
              'auto_reply',
              message.channelId,
              ancestorChannelIdsOf(message.channel, message.guild?.channels.cache),
            ))
        )
          return;
        const preferences = snapshot?.settings.autoReply;
        let release: (() => void) | undefined;
        let denied = false;
        const send = async (
          feature: UsageFeature,
          deliver: () => Promise<unknown>,
        ): Promise<void> => {
          if (denied) return;
          if (settings !== undefined && release === undefined) {
            release = cooldown.reserve(
              `${guildId}:${message.channelId}`,
              (preferences?.cooldownSeconds ?? 0) * 1000,
            );
            if (release === undefined) {
              denied = true;
              return;
            }
          }
          await deliver();
          usage?.record(guildId, feature, message.author.id);
        };

        try {
          // Stored replies are member-authored, so they never ping anyone.
          const reply =
            preferences?.keywords === false
              ? null
              : await safeLookup(
                  registry,
                  guildId,
                  { kind: 'keyword', input: message.content },
                  logger,
                );
          if (reply !== null) {
            await send('auto_reply:keyword', () =>
              message.channel.send({ content: reply, allowedMentions: { parse: [] } }),
            );
          }

          if (
            (preferences?.random ?? true) &&
            Math.random() < (preferences?.probability ?? config.globalLuckyProbability)
          ) {
            const randomReply = await safeLookup(registry, guildId, { kind: 'random' }, logger);
            if (randomReply !== null) {
              await send('auto_reply:random', () =>
                message.channel.send({ content: randomReply, allowedMentions: { parse: [] } }),
              );
            }
          }

          if ((preferences?.reactions ?? true) && LONG_HAIR_REGEX.test(message.content)) {
            await send('auto_reply:long_hair', () =>
              message.channel.send(t.t('replies:auto_reply.long_hair_line')),
            );
          }

          const diceResult =
            preferences?.dice === false ? null : rollDice(message.content, bindTranslator(t));
          if (diceResult !== null) {
            await send('auto_reply:dice', () => message.channel.send(diceResult));
          }
        } finally {
          release?.();
        }
      },
    },
  };
};
