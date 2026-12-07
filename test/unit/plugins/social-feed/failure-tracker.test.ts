/**
 * The feed failure tracker turns a per-pass stream of upstream failures
 * into start, daily-reminder and recovery lines, so an intermittent
 * account cannot flood the error log while a genuine fault still does.
 */
import { describe, expect, it, vi } from 'vitest';

import { FeedError, type FeedErrorCode } from '../../../../src/core/errors';
import { createFakeClock } from '../../../../src/core/time';
import {
  createFeedFailureTracker,
  type FeedAccountRef,
} from '../../../../src/plugins/social-feed/internal';
import { silentLogger } from '../../../fixtures/runtime';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Local noon, so adding hours never crosses midnight by accident. */
const START_MS = new Date(2026, 11, 7, 12, 0, 0).getTime();

const ref = (account = 'alice'): FeedAccountRef => ({
  key: `x:${account}`,
  platform: 'x',
  account,
  guildIds: ['g-1'],
});

const feedError = (code: FeedErrorCode, status?: string): FeedError<Record<string, string>> =>
  new FeedError({
    code,
    messageKey: 'errors:feed.fetch_failed',
    messageParams: { platform: 'X', account: 'alice', ...(status ? { status } : {}) },
    context: { operation: 'test' },
  });

const setup = () => {
  const logger = silentLogger();
  const warn = vi.spyOn(logger, 'warn');
  const info = vi.spyOn(logger, 'info');
  const error = vi.spyOn(logger, 'error');
  const clock = createFakeClock(START_MS);
  const tracker = createFeedFailureTracker({ logger, clock });
  return { tracker, clock, warn, info, error };
};

describe('createFeedFailureTracker', () => {
  it('warns on the first failure and stays silent while the same failure repeats', () => {
    const { tracker, clock, warn, error } = setup();
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));
    clock.advance(60_000);
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));

    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        component: 'social-feed',
        platform: 'x',
        account: 'alice',
        guildIds: ['g-1'],
        failure: 'FEED_UPSTREAM_5XX 503',
      }),
      'social-feed: timeline fetch failing; retrying every poll',
    );
  });

  it('logs one recovery line with the failure count and duration', () => {
    const { tracker, clock, info } = setup();
    tracker.failed(ref(), feedError('FEED_TIMEOUT', 'ETIMEDOUT'));
    clock.advance(60_000);
    tracker.failed(ref(), feedError('FEED_TIMEOUT', 'ETIMEDOUT'));
    clock.advance(60_000);
    tracker.succeeded(ref());
    tracker.succeeded(ref());

    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        account: 'alice',
        failure: 'FEED_TIMEOUT ETIMEDOUT',
        failures: 2,
        durationMs: 120_000,
      }),
      'social-feed: timeline fetch recovered',
    );
  });

  it('logs nothing for a success that follows no failure', () => {
    const { tracker, info, warn } = setup();
    tracker.succeeded(ref());
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns again when the failure changes, keeping the original start time', () => {
    const { tracker, clock, warn, info } = setup();
    tracker.failed(ref(), feedError('FEED_TIMEOUT', 'ETIMEDOUT'));
    clock.advance(30_000);
    tracker.failed(ref(), feedError('FEED_RATE_LIMITED', '429'));
    clock.advance(30_000);
    tracker.succeeded(ref());

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1]?.[0]).toMatchObject({ failure: 'FEED_RATE_LIMITED 429' });
    expect(info.mock.calls[0]?.[0]).toMatchObject({ failures: 2, durationMs: 60_000 });
  });

  it('reminds about a persisting missing account at most once per local day', () => {
    const { tracker, clock, warn } = setup();
    tracker.failed(ref(), feedError('FEED_NOT_FOUND', '404'));
    for (let i = 0; i < 10; i += 1) {
      clock.advance(60 * 60 * 1000);
      tracker.failed(ref(), feedError('FEED_NOT_FOUND', '404'));
    }
    expect(warn).toHaveBeenCalledTimes(1);

    clock.advance(DAY_MS);
    tracker.failed(ref(), feedError('FEED_NOT_FOUND', '404'));
    tracker.failed(ref(), feedError('FEED_NOT_FOUND', '404'));

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ failure: 'FEED_NOT_FOUND 404', failures: 12 }),
      'social-feed: account still not found; check the subscription',
    );
  });

  it('does not repeat other transient failures on a new day', () => {
    const { tracker, clock, warn } = setup();
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '502'));
    clock.advance(DAY_MS);
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '502'));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('tracks distinct accounts independently', () => {
    const { tracker, warn, info } = setup();
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    tracker.failed(ref('bob'), feedError('FEED_NOT_FOUND', '404'));
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    tracker.succeeded(ref('bob'));

    expect(warn).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toMatchObject({ account: 'bob', failures: 1 });
  });

  it('keeps unexpected errors at error level and out of the failing state', () => {
    const { tracker, warn, info, error } = setup();
    const boom = new Error('parser crashed');
    tracker.failed(ref(), boom);
    tracker.failed(ref(), feedError('FEED_INVALID_ACCOUNT'));
    tracker.succeeded(ref());

    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'social-feed', account: 'alice', err: boom }),
      'social-feed: timeline fetch failed unexpectedly',
    );
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('keys a failure without a status by its code alone', () => {
    const { tracker, warn } = setup();
    tracker.failed(ref(), feedError('FEED_FETCH_FAILED'));
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ failure: 'FEED_FETCH_FAILED' });
  });

  it('forgets accounts no subscription follows any more', () => {
    const { tracker, warn, info } = setup();
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    tracker.failed(ref('bob'), feedError('FEED_NOT_FOUND', '404'));
    tracker.retain(new Set([ref('bob').key]));

    tracker.succeeded(ref('alice'));
    expect(info).not.toHaveBeenCalled();

    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    tracker.failed(ref('bob'), feedError('FEED_NOT_FOUND', '404'));
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
