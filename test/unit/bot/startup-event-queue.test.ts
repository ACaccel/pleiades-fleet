/**
 * Unit tests for {@link StartupEventQueue}: held events run in arrival order
 * on release, expiring events are answered instead of run, the queue is
 * bounded, and one failing event never stops the others.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StartupEventQueue } from '../../../src/bot/startup-event-queue';
import { spyLogger } from '../../fixtures/runtime';

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

describe('StartupEventQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs held events in arrival order on release and stops holding', async () => {
    const logger = spyLogger();
    const queue = new StartupEventQueue(logger);
    const ran: string[] = [];
    queue.hold(() => ran.push('a'));
    queue.hold(async () => {
      ran.push('b');
    });
    queue.hold(() => ran.push('c'));

    expect(queue.holding).toBe(true);
    expect(ran).toEqual([]);
    queue.release();
    await flush();

    expect(ran).toEqual(['a', 'b', 'c']);
    expect(queue.holding).toBe(false);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      { released: 3, dropped: 0 },
      'startup events released',
    );
  });

  it('releases silently when nothing was held and ignores a second release', async () => {
    const logger = spyLogger();
    const queue = new StartupEventQueue(logger);

    queue.release();
    queue.release();

    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('rejects an event offered after release', () => {
    const queue = new StartupEventQueue(spyLogger());
    queue.release();

    expect(() => queue.hold(() => {})).toThrow(TypeError);
  });

  it('answers an expired event instead of running it', async () => {
    const queue = new StartupEventQueue(spyLogger());
    const run = vi.fn();
    const onExpire = vi.fn();
    const later = vi.fn();
    queue.hold(run, { afterMs: 2000, onExpire });
    queue.hold(later);

    await vi.advanceTimersByTimeAsync(2000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    queue.release();
    await flush();

    expect(run).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('runs an event released before its expiry and cancels the expiry', async () => {
    const queue = new StartupEventQueue(spyLogger());
    const run = vi.fn();
    const onExpire = vi.fn();
    queue.hold(run, { afterMs: 2000, onExpire });

    await vi.advanceTimersByTimeAsync(1999);
    queue.release();
    await vi.advanceTimersByTimeAsync(5000);

    expect(run).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('drops the oldest event when full, answering it when it can expire', async () => {
    const logger = spyLogger();
    const queue = new StartupEventQueue(logger, 2);
    const ran: string[] = [];
    const onExpire = vi.fn();
    queue.hold(() => ran.push('a'), { afterMs: 2000, onExpire });
    queue.hold(() => ran.push('b'));
    queue.hold(() => ran.push('c'));
    queue.hold(() => ran.push('d'));
    await flush();

    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { maxHeld: 2 },
      'startup event queue is full; dropping the oldest held events',
    );
    queue.release();
    await vi.advanceTimersByTimeAsync(5000);

    expect(ran).toEqual(['c', 'd']);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenLastCalledWith(
      { released: 2, dropped: 2 },
      'startup events released; some were dropped',
    );
  });

  it('discards held events without running or expiring them', async () => {
    const queue = new StartupEventQueue(spyLogger());
    const run = vi.fn();
    const onExpire = vi.fn();
    queue.hold(run, { afterMs: 2000, onExpire });

    queue.discard();
    queue.release();
    await vi.advanceTimersByTimeAsync(5000);

    expect(queue.holding).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('logs a failing event and still runs the ones after it', async () => {
    const logger = spyLogger();
    const queue = new StartupEventQueue(logger);
    const boom = new Error('boom');
    const after = vi.fn();
    queue.hold(() => {
      throw boom;
    });
    queue.hold(async () => {
      throw boom;
    });
    queue.hold(after);

    queue.release();
    await flush();

    expect(after).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith({ err: boom }, 'held startup event failed');
  });
});
