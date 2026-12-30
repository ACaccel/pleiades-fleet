/**
 * Collapses repeated timeline-read failures into start and recovery lines.
 *
 * Free upstreams (FxTwitter, RSS endpoints) fail intermittently per account,
 * and the poller retries every pass, so logging each failure buried real
 * errors. Per `(platform, account)` the tracker keeps one outage, from the
 * first failed read to the next successful one:
 *
 * - an outage shorter than {@link WARN_AFTER_MS} logs nothing: most end within
 *   a few passes and delay posts without losing any;
 * - the first failure at or past that age warns once, with its failure key
 *   (error code plus HTTP status), the failure count and the duration;
 * - every other failure is silent, whatever its key: an upstream in trouble
 *   alternates between answers (FxTwitter between 404 and 500), and that is
 *   still one outage;
 * - a reported outage whose latest failure is `FEED_NOT_FOUND` warns again at
 *   most once per local day, because a renamed or suspended account needs an
 *   operator to fix the subscription;
 * - the successful read that ends a reported outage logs one info line with
 *   the failure count, the latest failure key and the duration.
 *
 * Errors outside the transient {@link FeedError} codes are not tracked and
 * stay `error`. State is in memory only: a restart forgets it, and
 * {@link FeedFailureTracker.retain} drops accounts no subscription follows.
 */
import { FeedError, type FeedErrorCode } from '../../../core/errors';
import { logError, type Logger } from '../../../core/logger';
import type { Clock } from '../../../core/time';

/** Component name every line this module emits carries. */
const COMPONENT = 'social-feed';

/**
 * Age at which an outage is reported. In production nine in ten FxTwitter
 * outages ended within 23 minutes, so this reports the ones worth a look.
 */
const WARN_AFTER_MS = 30 * 60 * 1000;

/** Codes a later pass can plausibly clear without an operator. */
const TRANSIENT_CODES: ReadonlySet<FeedErrorCode> = new Set<FeedErrorCode>([
  'FEED_FETCH_FAILED',
  'FEED_TIMEOUT',
  'FEED_UPSTREAM_5XX',
  'FEED_RATE_LIMITED',
  'FEED_NOT_FOUND',
  'FEED_INVALID_RESPONSE',
]);

/** One followed account, as the poller groups it. */
export interface FeedAccountRef {
  /** Unique per `(platform, account)`; the poller's group key. */
  readonly key: string;
  readonly platform: string;
  readonly account: string;
  /** Guilds whose subscriptions this read serves. */
  readonly guildIds: readonly string[];
}

/** Read-failure bookkeeping across passes. */
export interface FeedFailureTracker {
  /** Record a failed read of `ref`'s timeline. */
  failed(ref: FeedAccountRef, error: unknown): void;
  /** Record a successful read; logs recovery when `ref` was failing. */
  succeeded(ref: FeedAccountRef): void;
  /** Forget every account whose key is not in `activeKeys`. */
  retain(activeKeys: ReadonlySet<string>): void;
}

interface FailureState {
  /** Key and code of the latest failure; they may change during an outage. */
  failure: string;
  code: FeedErrorCode;
  /** When the outage started. */
  readonly sinceMs: number;
  failures: number;
  /** Local `YYYY-MM-DD` of the last warning; unset until the outage is reported. */
  warnedDay?: string;
}

interface FeedFailureTrackerDeps {
  readonly logger: Logger;
  readonly clock: Clock;
}

/** The transient {@link FeedError} code of `error`, or `undefined`. */
export const transientFeedCode = (error: unknown): FeedErrorCode | undefined =>
  error instanceof FeedError && TRANSIENT_CODES.has(error.code as FeedErrorCode)
    ? (error.code as FeedErrorCode)
    : undefined;

/** `FEED_NOT_FOUND 404`: code plus the HTTP status or transport label when known. */
const failureKey = (error: FeedError, code: FeedErrorCode): string => {
  const params = error.messageParams as Readonly<Record<string, unknown>> | undefined;
  const status = params?.['status'];
  return typeof status === 'string' && status !== '' ? `${code} ${status}` : code;
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** Process-local day, matching the log files' daily rotation. */
const localDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const createFeedFailureTracker = (deps: FeedFailureTrackerDeps): FeedFailureTracker => {
  const states = new Map<string, FailureState>();
  const bindings = (ref: FeedAccountRef): Record<string, unknown> => ({
    component: COMPONENT,
    platform: ref.platform,
    account: ref.account,
    guildIds: ref.guildIds,
  });

  return {
    failed(ref, error): void {
      const code = transientFeedCode(error);
      if (code === undefined) {
        logError(deps.logger, null, error, {
          component: COMPONENT,
          message: 'timeline fetch failed unexpectedly',
          fields: { platform: ref.platform, account: ref.account, guildIds: ref.guildIds },
        });
        return;
      }
      const nowMs = deps.clock.now();
      const today = localDay(nowMs);
      const failure = failureKey(error as FeedError, code);
      const previous = states.get(ref.key);
      const state = previous ?? { failure, code, sinceMs: nowMs, failures: 0 };
      if (previous === undefined) states.set(ref.key, state);
      state.failures += 1;
      state.failure = failure;
      state.code = code;
      const durationMs = nowMs - state.sinceMs;
      const fields = { ...bindings(ref), failure, failures: state.failures, durationMs };
      if (state.warnedDay === undefined) {
        if (durationMs < WARN_AFTER_MS) return;
        state.warnedDay = today;
        deps.logger.warn(
          { ...fields, err: error },
          'social-feed: timeline fetch failing; retrying every poll',
        );
        return;
      }
      if (state.code === 'FEED_NOT_FOUND' && state.warnedDay !== today) {
        state.warnedDay = today;
        deps.logger.warn(fields, 'social-feed: account still not found; check the subscription');
      }
    },

    succeeded(ref): void {
      const state = states.get(ref.key);
      if (state === undefined) return;
      states.delete(ref.key);
      if (state.warnedDay === undefined) return;
      deps.logger.info(
        {
          ...bindings(ref),
          failure: state.failure,
          failures: state.failures,
          durationMs: deps.clock.now() - state.sinceMs,
        },
        'social-feed: timeline fetch recovered',
      );
    },

    retain(activeKeys): void {
      for (const key of states.keys()) {
        if (!activeKeys.has(key)) states.delete(key);
      }
    },
  };
};
