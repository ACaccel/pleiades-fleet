/**
 * Unit tests for the shared retry primitive.
 *
 * `isRetryableError` is the branch-dense half — every accepted shape and
 * a representative rejection gets a case, because a wrongly-classified
 * error either burns the whole backoff budget on a permanent failure or
 * gives up on a recoverable one. `retryWithBackoff` is driven with fake
 * timers so the backoff waits cost no wall-clock time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isRetryableError, retryWithBackoff } from '../../../../src/core/retry';

describe('isRetryableError', () => {
  it.each([null, undefined])('rejects the empty value %s', (value) => {
    expect(isRetryableError(value)).toBe(false);
  });

  it.each([500, 502, 503, 599, 429])('accepts a transient status %i', (status) => {
    expect(isRetryableError({ status })).toBe(true);
  });

  it('accepts a discord.js-style `httpStatus`', () => {
    expect(isRetryableError({ httpStatus: 503 })).toBe(true);
  });

  it('accepts an axios-style nested `response.status`', () => {
    expect(isRetryableError({ response: { status: 500 } })).toBe(true);
  });

  it.each([400, 401, 403, 404, 422])('rejects a client-error status %i', (status) => {
    expect(isRetryableError({ status })).toBe(false);
  });

  it('prefers the flat status over the nested one when both are present', () => {
    // A flat 404 with a nested 500 must not be retried: the flat field is
    // the one discord.js sets, and it is the authoritative outcome.
    expect(isRetryableError({ status: 404, response: { status: 500 } })).toBe(false);
  });

  it.each(['ConnectTimeoutError', 'AbortError', 'FetchError'])(
    'accepts the transient error name %s',
    (name) => {
      expect(isRetryableError({ name })).toBe(true);
    },
  );

  it('rejects an unrelated error name', () => {
    expect(isRetryableError({ name: 'TypeError' })).toBe(false);
  });

  it.each([
    'ECONNRESET',
    'ECONNREFUSED',
    'ECONNABORTED',
    'ETIMEDOUT',
    'EPIPE',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENETDOWN',
    'ENOTFOUND',
    'EAI_AGAIN',
    'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT',
  ])('accepts the socket-level code %s', (code) => {
    expect(isRetryableError({ code })).toBe(true);
  });

  it('accepts the bare Node socket error a lost route produces', () => {
    // Exact shape Node throws when the host loses its route to Discord
    // mid-read: a plain Error with the errno name as `code` and no status.
    const err = Object.assign(new Error('read EHOSTUNREACH'), {
      code: 'EHOSTUNREACH',
      errno: -113,
      syscall: 'read',
    });
    expect(isRetryableError(err)).toBe(true);
  });

  it('rejects a non-string code', () => {
    expect(isRetryableError({ code: 113 })).toBe(false);
  });

  it('rejects an unrelated transport code', () => {
    expect(isRetryableError({ code: 'ERR_BAD_REQUEST' })).toBe(false);
  });

  it.each(['ConnectTimeoutError: fetch failed', 'Service Unavailable'])(
    'falls back to the stringified message for %s',
    (message) => {
      expect(isRetryableError(new Error(message))).toBe(true);
    },
  );

  it('rejects an error whose message matches nothing', () => {
    expect(isRetryableError(new Error('Unknown Channel'))).toBe(false);
  });

  it('rejects a primitive that carries no retry signal', () => {
    expect(isRetryableError('nope')).toBe(false);
  });
});

describe('retryWithBackoff', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Pin the jitter so the asserted delays are exact rather than a range.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns the value without waiting when the first attempt succeeds', async () => {
    const fn = vi.fn(async () => 'ok');
    await expect(retryWithBackoff(fn)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries any failure by default, waiting 250 ms then 500 ms', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('1'))
      .mockRejectedValueOnce(new Error('2'))
      .mockResolvedValue('recovered');

    const promise = retryWithBackoff(fn);
    await vi.advanceTimersByTimeAsync(249);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);

    await expect(promise).resolves.toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('gives up after three attempts by default and rethrows the last error', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('second'))
      .mockRejectedValueOnce(new Error('last'));

    const promise = retryWithBackoff(fn);
    const assertion = expect(promise).rejects.toThrow('last');
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('honours `attempts` and `initialDelayMs`', async () => {
    const cause = Object.assign(new Error('still down'), { status: 500 });
    const fn = vi.fn(async () => {
      throw cause;
    });

    const promise = retryWithBackoff(fn, { attempts: 5, initialDelayMs: 10 });
    const assertion = expect(promise).rejects.toBe(cause);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;

    expect(fn).toHaveBeenCalledTimes(5);
  });

  it('makes exactly one attempt when `attempts` is 1', async () => {
    const cause = new Error('down');
    const fn = vi.fn(async () => {
      throw cause;
    });

    await expect(retryWithBackoff(fn, { attempts: 1 })).rejects.toBe(cause);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('rethrows a failure `isRetryable` rejects immediately, without a wait', async () => {
    const cause = Object.assign(new Error('Unknown Channel'), { status: 404 });
    const fn = vi.fn(async () => {
      throw cause;
    });

    await expect(retryWithBackoff(fn, { isRetryable: isRetryableError })).rejects.toBe(cause);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries a failure `isRetryable` accepts', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 503 }))
      .mockResolvedValue('recovered');

    const promise = retryWithBackoff(fn, { isRetryable: isRetryableError });
    await vi.advanceTimersByTimeAsync(250);

    await expect(promise).resolves.toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('scales each wait by the jitter factor when `jitter` is on', async () => {
    vi.mocked(Math.random).mockReturnValue(0);
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('1'))
      .mockRejectedValueOnce(new Error('2'))
      .mockResolvedValue('done');

    const promise = retryWithBackoff(fn, { initialDelayMs: 100, jitter: true });

    // `0.5 + 0` halves the nominal 100 ms and 200 ms waits.
    await vi.advanceTimersByTimeAsync(49);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(99);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);

    await expect(promise).resolves.toBe('done');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
