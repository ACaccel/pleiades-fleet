/**
 * The feed failure tracker turns a per-pass stream of upstream failures
 * into report, daily-reminder and recovery lines for outages that last, so
 * an intermittent account cannot flood the log while a genuine fault still
 * shows.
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
/** The age at which an outage is reported. */
const REPORT_AFTER_MS = 30 * 60 * 1000;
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
  it('logs nothing for an outage that ends before the report age', () => {
    const { tracker, clock, warn, info, error } = setup();
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));
    clock.advance(REPORT_AFTER_MS - 1);
    tracker.failed(ref(), feedError('FEED_NOT_FOUND', '404'));
    tracker.succeeded(ref());

    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('warns once when an outage reaches the report age and stays silent afterwards', () => {
    const { tracker, clock, warn, error } = setup();
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));
    clock.advance(REPORT_AFTER_MS);
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));
    clock.advance(60_000);
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '503'));

    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        component: 'social-feed',
        platform: 'x',
        account: 'alice',
        guildIds: ['g-1'],
        failure: 'FEED_UPSTREAM_5XX 503',
        failures: 2,
        durationMs: REPORT_AFTER_MS,
      }),
      'social-feed: timeline fetch failing; retrying every poll',
    );
  });

  it('logs one recovery line with the failure count and duration of a reported outage', () => {
    const { tracker, clock, info } = setup();
    tracker.failed(ref(), feedError('FEED_TIMEOUT', 'ETIMEDOUT'));
    clock.advance(REPORT_AFTER_MS);
    tracker.failed(ref(), feedError('FEED_TIMEOUT', 'ETIMEDOUT'));
    clock.advance(60_000);
    tracker.succeeded(ref());
    tracker.succeeded(ref());

    expect(info).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        account: 'alice',
        failure: 'FEED_TIMEOUT ETIMEDOUT',
        failures: 2,
        durationMs: REPORT_AFTER_MS + 60_000,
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

  it('treats alternating failures as one outage: one warning, one recovery', () => {
    const { tracker, clock, warn, info } = setup();
    for (const [code, status] of [
      ['FEED_NOT_FOUND', '404'],
      ['FEED_UPSTREAM_5XX', '500'],
      ['FEED_NOT_FOUND', '404'],
      ['FEED_UPSTREAM_5XX', '500'],
    ] as const) {
      tracker.failed(ref(), feedError(code, status));
      clock.advance(REPORT_AFTER_MS);
    }
    tracker.succeeded(ref());

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ failure: 'FEED_UPSTREAM_5XX 500' });
    expect(info).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        failure: 'FEED_UPSTREAM_5XX 500',
        failures: 4,
        durationMs: 4 * REPORT_AFTER_MS,
      }),
      'social-feed: timeline fetch recovered',
    );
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

  it('reminds daily only while the latest failure is a missing account', () => {
    const { tracker, clock, warn } = setup();
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '500'));
    clock.advance(DAY_MS);
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '500'));
    clock.advance(DAY_MS);
    tracker.failed(ref(), feedError('FEED_UPSTREAM_5XX', '500'));
    expect(warn).toHaveBeenCalledTimes(1);

    tracker.failed(ref(), feedError('FEED_NOT_FOUND', '404'));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ failure: 'FEED_NOT_FOUND 404', failures: 4 }),
      'social-feed: account still not found; check the subscription',
    );
  });

  it('tracks distinct accounts independently', () => {
    const { tracker, clock, warn, info } = setup();
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    clock.advance(REPORT_AFTER_MS);
    tracker.failed(ref('bob'), feedError('FEED_NOT_FOUND', '404'));
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    tracker.succeeded(ref('bob'));
    tracker.succeeded(ref('alice'));

    // Only alice's outage reached the report age.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ account: 'alice' });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toMatchObject({ account: 'alice', failures: 2 });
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
    const { tracker, clock, warn } = setup();
    tracker.failed(ref(), feedError('FEED_FETCH_FAILED'));
    clock.advance(REPORT_AFTER_MS);
    tracker.failed(ref(), feedError('FEED_FETCH_FAILED'));
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ failure: 'FEED_FETCH_FAILED' });
  });

  it('forgets accounts no subscription follows any more', () => {
    const { tracker, clock, warn, info } = setup();
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    tracker.retain(new Set([ref('bob').key]));
    clock.advance(REPORT_AFTER_MS);

    // Alice's outage was forgotten, so this failure starts a new one.
    tracker.failed(ref('alice'), feedError('FEED_NOT_FOUND', '404'));
    expect(warn).not.toHaveBeenCalled();
    tracker.succeeded(ref('alice'));
    expect(info).not.toHaveBeenCalled();
  });
});
