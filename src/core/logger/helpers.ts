/**
 * Handler-facing structured-log helpers — the canonical facade over the
 * typed {@link Logger} for handler / plugin / event callsites.
 *
 * Invariant: the {@link Logger} passed in MUST already carry `bot` in
 * its base bindings. `createBootstrapLogger` (the only production
 * Logger factory) attaches `{ bot: <clientId> }` via pino's `base`, so
 * every child inherits it. These helpers therefore never re-bind `bot`
 * themselves: a second binding would put two `bot` fields on every JSON
 * record, which pino's pretty printer and `jq` consumers would have to
 * disambiguate. No helper takes a `clientId` parameter, so there is no
 * way to reintroduce the duplicate.
 *
 * Depends only on the {@link Logger} interface; helpers that touch
 * discord.js or the filesystem live under `src/infra/discord/`.
 */
import type { Logger } from './logger';

/**
 * Names the source of an error line. The headline becomes
 * `"<component>: <message>"` and the record carries a `component` field,
 * so operators and the log digest can count failures per feature.
 */
export interface ErrorLogContext {
  /** Stable owner name, such as a plugin id (`social-feed`) or `router`. */
  readonly component: string;
  /** What failed, lower case and without the component, e.g. `timeline fetch failed`. */
  readonly message: string;
  /** Extra structured fields (trace id, account, feature); never message content. */
  readonly fields?: Readonly<Record<string, unknown>>;
}

/** Headline for callers that have not named their source yet. */
const DEFAULT_ERROR_HEADLINE = 'errorLogger';

/**
 * Log an unexpected error. `err` may be a DomainError instance, a native
 * Error, or any thrown value — pino's serialiser preserves stack + cause
 * for Error subclasses; non-Error throws are emitted under the `raw` key.
 *
 * `context` names the failing component and operation, and the headline
 * reads `<component>: <message>`; without it the headline is the generic
 * `errorLogger`.
 *
 * `logger === undefined` is a defensive no-op for the pre-`run()` window;
 * any handler-context callsite is guaranteed to receive a defined logger.
 */
export const logError = (
  logger: Logger | undefined,
  guildId: string | null | undefined,
  err: unknown,
  context?: ErrorLogContext,
): void => {
  if (logger === undefined) return;
  const child =
    guildId === null || guildId === undefined || guildId === ''
      ? logger
      : logger.child({ guildId });
  const headline =
    context === undefined ? DEFAULT_ERROR_HEADLINE : `${context.component}: ${context.message}`;
  const source = context === undefined ? {} : { component: context.component, ...context.fields };
  if (err instanceof Error) {
    child.error({ ...source, err }, headline);
  } else {
    child.error({ ...source, raw: err }, headline);
  }
};

/**
 * Bot-scoped info-level log for operator-facing system messages.
 *
 * `msg` is passed as the pino headline argument, not in a binding
 * object: a `{ msg }` binding collides with pino's `messageKey` default
 * (`'msg'`) and would override the headline, losing the operator text in
 * the pretty output. `bot` is ambient via the logger's base bindings, so there is
 * no `child({ bot })` rebind here.
 */
export const logSystem = (logger: Logger | undefined, msg: string): void => {
  logger?.info(msg);
};

/**
 * Audit-log-style line tagged with the guild's display name.
 *
 * `details` carries the event-specific structured fields (command,
 * user, channel, oldMessage / newMessage, etc.). It is splatted onto
 * the pino record so file consumers (`jq`, log search) can filter on
 * the exact field; the headline is the upper-cased `eventType` so
 * pretty consoles read like `MESSAGE_UPDATE`. Newlines inside any
 * string field are preserved verbatim — JSON.stringify escapes them
 * in the file sink, and pretty rendering shows them on one line per
 * field via the multi-line formatter. `bot` is ambient via the
 * logger's base bindings; only `guildId` / `guildName` are bound here.
 */
export const logGuildEvent = (
  logger: Logger | undefined,
  guildId: string,
  eventType: string,
  details: Readonly<Record<string, unknown>>,
  guildName: string,
): void => {
  const headline = eventType.toUpperCase();
  logger?.child({ guildId, guildName }).info({ eventType: headline, ...details }, headline);
};
