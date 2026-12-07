/**
 * Handler-boundary error reply helper. Every handler `catch` routes a
 * failure to two channels:
 *
 *   1. **Operator** — always a structured log line with the full error and
 *      a `traceId`.
 *   2. **User** — one localised reply: a {@link DomainError}'s `messageKey`
 *      and `messageParams`, or for anything else the command's
 *      `replies:<feature>.failed` copy carrying the `traceId`.
 *
 * Both channels live in one helper so the `traceId` the user sees is
 * guaranteed to match the logged one.
 *
 * Expired-interaction errors (see `isExpiredInteractionError`) are
 * swallowed, as in {@link requireGuildRepos}: a dead interaction cannot be
 * replied to, and re-throwing would only reach the dispatcher's outer catch.
 */
import type {
  BaseInteraction,
  ContextMenuCommandInteraction,
  RepliableInteraction,
} from 'discord.js';
import { MessageFlags } from 'discord.js';

import { DomainError } from '../../core/errors';
import type { Translator } from '../../core/i18n';
import { logError, logSystem, ops, type Logger } from '../../core/logger';

import { isExpiredInteractionError } from './expired-interaction';
import { describeInteraction } from './interaction-feature';
import { sendFailureText, type FailureTarget } from './v2/failure';

/**
 * Same widening rationale as `reply-translated.ts`: `executeCommand`
 * is typed against the abstract `ContextMenuCommandInteraction` base,
 * which is wider than the concrete subclasses `RepliableInteraction`
 * lists. Every value at runtime carries `.reply` / `.editReply`.
 */
type HandlerInteraction = RepliableInteraction | ContextMenuCommandInteraction;

/**
 * Short, stable correlation id minted for the non-`DomainError`
 * fallback path. Six lowercase base-36 chars is enough entropy for a
 * support-ticket lookup and stays readable inside a user-facing
 * message. Matches the shape `ConnectionManager` mints for disabled
 * guilds so operators see one consistent id format.
 */
const generateTraceId = (): string => Math.random().toString(36).slice(2, 8).padStart(6, '0');

/** Feature label for an interaction the router does not classify. */
const UNKNOWN_FEATURE = 'unknown';

/** How the user-facing error reply is delivered. */
export interface ErrorReplyOptions {
  /**
   * The interaction was acknowledged publicly but the error must reach only
   * the invoker: the public reply is deleted and the error sent as an
   * ephemeral follow-up instead of edited into it.
   */
  readonly privateAfterPublicReply?: boolean;
  /**
   * A button press or menu choice already acknowledged (for example with
   * `deferUpdate`) sends the error as a private follow-up instead of editing
   * the message it sits on, so a rejected press never changes a shared panel.
   */
  readonly followUpOnButton?: boolean;
  /**
   * Errors the caller expects, such as rejected input or access: they are
   * answered like any other but not logged at error level.
   */
  readonly expected?: (error: unknown) => boolean;
}

/**
 * Reply or edit depending on the interaction's acknowledged state. A
 * Components V2 reply is never edited with `content`; see
 * {@link sendFailureText}.
 */
const sendUserChannel = async (
  bot: { logger: Logger | undefined },
  interaction: HandlerInteraction,
  content: string,
  options: ErrorReplyOptions,
): Promise<void> => {
  try {
    const acknowledged = interaction.deferred || interaction.replied;
    if (acknowledged && options.privateAfterPublicReply === true) {
      await interaction.deleteReply();
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      return;
    }
    if (
      acknowledged &&
      options.followUpOnButton === true &&
      (interaction.isButton() || interaction.isStringSelectMenu())
    ) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      return;
    }
    await sendFailureText(interaction as unknown as FailureTarget, content);
  } catch (err) {
    if (isExpiredInteractionError(err)) {
      logSystem(bot.logger, ops.router.replySkipped(err.code));
      return;
    }
    throw err;
  }
};

/**
 * Resolve the user-facing message for `error`.
 *
 * Exported for unit tests that want to assert the channel selection
 * without driving a Discord interaction fixture.
 *
 * A `DomainError` resolves taxonomy-driven via its `messageKey`. As a
 * defensive measure the helper detects an unresolved key — i18next
 * echoes the key verbatim on a catalog miss — and degrades to the
 * per-feature `replies:<feature>.failed` copy instead of surfacing a
 * raw `errors:*` key to the user. This keeps the boundary robust if a
 * `DomainError` ever carries a `messageKey` with no catalog entry.
 *
 * @param translator bot translator.
 * @param error the caught value (a `DomainError`, a native `Error`, or
 *   any thrown value).
 * @param fallbackKey the command's `replies:<feature>.failed` key.
 * @param traceId correlation id, interpolated into the fallback copy.
 */
export const resolveErrorReply = (
  translator: Translator,
  error: unknown,
  fallbackKey: string,
  traceId: string,
): string => {
  if (error instanceof DomainError) {
    const resolved = translator.t(error.messageKey, error.messageParams);
    // i18next returns the key unchanged on a catalog miss. Fall back to
    // the toned per-feature copy rather than show a raw key.
    if (resolved !== error.messageKey && resolved.length > 0) {
      return resolved;
    }
    return translator.t(fallbackKey, { traceId });
  }
  return translator.t(fallbackKey, { traceId });
};

/** Context the boundary helper needs from the `BaseBot` instance. */
interface ErrorReplyBot {
  readonly logger: Logger | undefined;
  readonly translator: Translator;
}

/**
 * The interaction's feature id, or {@link UNKNOWN_FEATURE}. This runs on
 * the failure path after an arbitrary error, so classification must never
 * throw and cost the member their error reply.
 */
const featureOf = (interaction: BaseInteraction): string => {
  try {
    return describeInteraction(interaction)?.feature ?? UNKNOWN_FEATURE;
  } catch {
    return UNKNOWN_FEATURE;
  }
};

/**
 * Operator log for a handler-boundary error: the error itself, headlined
 * `router: handler failed in <feature>` with `feature` and `traceId`
 * fields, and the greppable `ops:router.handler_error` marker. The
 * feature id ({@link describeInteraction}) names the command or custom-ID
 * prefix so a trace id leads straight to the failing handler.
 */
export const logHandlerError = (
  logger: Logger | undefined,
  interaction: BaseInteraction,
  guildId: string | null,
  error: unknown,
  traceId: string,
): void => {
  const feature = featureOf(interaction);
  logError(logger, guildId, error, {
    component: 'router',
    message: `handler failed in ${feature}`,
    fields: { feature, traceId },
  });
  logSystem(logger, ops.router.handlerError(traceId, feature));
};

/**
 * Handle a handler-boundary error: write the operator log and send the
 * user-facing reply, both stamped with the same `traceId`.
 *
 * @param interaction the interaction whose handler threw.
 * @param bot the running bot (logger / translator).
 * @param error the caught value.
 * @param fallbackKey the command's `replies:<feature>.failed` key, used
 *   only when `error` is not a `DomainError`.
 * @param guildId optional guild id for the structured log scope.
 * @param options delivery of the user-facing reply; see {@link ErrorReplyOptions}.
 */
export const replyForError = async (
  interaction: HandlerInteraction,
  bot: ErrorReplyBot,
  error: unknown,
  fallbackKey: string,
  guildId?: string | null,
  options: ErrorReplyOptions = {},
): Promise<void> => {
  const traceId = generateTraceId();
  // Operator channel: log the full error unless the caller expects it. The
  // `traceId` is attached so the line correlates with the user-facing
  // fallback message; for a `DomainError` the id is unused by the user
  // channel but still recorded for completeness.
  if (options.expected?.(error) !== true) {
    logHandlerError(bot.logger, interaction, guildId ?? null, error, traceId);
  }
  // User channel.
  const content = resolveErrorReply(bot.translator, error, fallbackKey, traceId);
  await sendUserChannel(bot, interaction, content, options);
};
