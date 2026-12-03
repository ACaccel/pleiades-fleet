/**
 * Bounded exponential-backoff retry, the one retry primitive in the codebase.
 *
 * Two kinds of caller share it:
 *   - Boot-time job rebuilds (activities, giveaways, temp roles, roll calls,
 *     announcements, moderation votes) retry every failure a few times, so a
 *     transient MongoDB blip does not leave a guild's scheduled work missing
 *     for the life of the process. They use the defaults.
 *   - Outbound HTTP polls (the X timeline source) retry only transient
 *     failures, passing an `isRetryable` predicate built on
 *     {@link isRetryableError}, and jitter the waits so concurrent callers do
 *     not synchronise their retry waves.
 *
 * Relationship to `isTransientNetworkError` (`core/errors`): that predicate
 * answers a narrower question — "is this thrown value one of the socket-level
 * resets the process-level `uncaughtException` net may tolerate?" It inspects
 * `Error` instances only and knows nothing about HTTP status codes or undici's
 * `UND_ERR_*` family. {@link isRetryableError} is deliberately broader,
 * because a bounded retry is cheap whereas swallowing an uncaught exception is
 * not. The two stay separate so widening the retry policy can never widen what
 * the crash handler tolerates.
 */

/** Attempts made, including the first, when the caller does not say. */
const DEFAULT_ATTEMPTS = 3;
/** First backoff wait; doubled after every retried failure. */
const DEFAULT_INITIAL_DELAY_MS = 250;

/**
 * Transport-level error codes worth another attempt. Node surfaces OS socket
 * failures as a bare `Error` whose `code` is the errno name; undici uses its
 * own `UND_ERR_*` family, and the shared HTTP client reports its total
 * deadline as `ETIMEDOUT`. Every entry describes a failure that clears on its
 * own once the network path recovers.
 */
const RETRYABLE_TRANSPORT_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET', // peer reset an established connection
  'ECONNREFUSED', // peer refused the connection (restart / failover)
  'ECONNABORTED', // connection aborted locally mid-flight
  'ETIMEDOUT', // connection, socket or request deadline timed out
  'EPIPE', // wrote to a socket the peer had already closed
  'EHOSTUNREACH', // no route to host
  'ENETUNREACH', // network unreachable
  'ENETDOWN', // local network interface is down
  'ENOTFOUND', // DNS lookup failed (transient resolver/outage)
  'EAI_AGAIN', // DNS lookup temporarily failed / timed out
  'UND_ERR_SOCKET', // undici: socket error on an in-flight request
  'UND_ERR_CONNECT_TIMEOUT', // undici: connect phase timed out
]);

/**
 * Wait `ms` on the global timer. Not `node:timers/promises`: test fake timers
 * replace only the global functions, and a retry test must not sleep for real.
 */
const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tunables for {@link retryWithBackoff}. Every field has a default. */
interface RetryOptions {
  /** Total attempts, including the first. Values below 1 still make one attempt. */
  readonly attempts?: number;
  /** Backoff wait before the second attempt, in milliseconds. */
  readonly initialDelayMs?: number;
  /**
   * Which thrown values are worth another attempt. Defaults to every
   * failure. Outbound HTTP callers pass a predicate built on
   * {@link isRetryableError} so a permanent failure (a 404, a validation
   * error) is not paid for several times; what counts as transient also
   * depends on who owns the rate-limit budget, so a caller may narrow it.
   */
  readonly isRetryable?: (err: unknown) => boolean;
  /**
   * Scale each wait by a random factor in `[0.5, 1.5)` so concurrent callers
   * hitting the same upstream do not retry in lockstep. Off by default.
   */
  readonly jitter?: boolean;
}

/**
 * Shape a retry decision can be read from. Thrown values reach here from
 * discord.js (`DiscordAPIError`: `status`), the shared HTTP client
 * (`HttpError`: `status` / `code`) and undici (`UND_ERR_*`), so every field
 * is optional and duck-typed.
 */
interface RetryableErrorShape {
  readonly status?: number;
  readonly httpStatus?: number;
  readonly name?: string;
  readonly code?: string;
}

/**
 * Decide whether a thrown value looks transient: a 5xx or 429 status, a
 * timeout or abort, or a transport-level socket / DNS failure. 4xx, Unknown
 * Channel and validation errors return false so a permanent failure
 * propagates at once.
 */
export const isRetryableError = (err: unknown): boolean => {
  if (err === null || err === undefined) return false;
  const anyErr = err as RetryableErrorShape;
  const status = anyErr.status ?? anyErr.httpStatus;
  if (typeof status === 'number' && (status >= 500 || status === 429)) return true;
  if (
    anyErr.name === 'ConnectTimeoutError' ||
    anyErr.name === 'AbortError' ||
    anyErr.name === 'TimeoutError' ||
    anyErr.name === 'FetchError'
  ) {
    return true;
  }
  if (typeof anyErr.code === 'string' && RETRYABLE_TRANSPORT_CODES.has(anyErr.code)) {
    return true;
  }
  const msg = String(err);
  return msg.includes('ConnectTimeoutError') || msg.includes('Service Unavailable');
};

/**
 * Run `op`, retrying with exponential backoff (`initialDelayMs`, then double
 * each time) while `isRetryable` accepts the thrown value and attempts remain.
 *
 * @throws the last thrown value once attempts are exhausted, or the first one
 *   `isRetryable` rejects — the error channel is never swallowed.
 */
export const retryWithBackoff = async <T>(
  op: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> => {
  const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
  const isRetryable = options.isRetryable ?? ((): boolean => true);
  let delay = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  // Unbounded `for` rather than a counted loop with a trailing throw: the
  // body always returns or throws, so there is no unreachable tail.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await op();
    } catch (err: unknown) {
      if (attempt >= attempts || !isRetryable(err)) throw err;
      await sleep(options.jitter === true ? delay * (0.5 + Math.random()) : delay);
      delay *= 2;
    }
  }
};
