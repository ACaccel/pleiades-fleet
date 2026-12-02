/**
 * Live-card edit coalescing: an idle card is edited at once, a burst
 * collapses into one trailing edit per interval, a closing edit lands
 * after any edit in flight and replaces pending ones, and shutdown drops
 * what is pending.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CardRefreshCoalescer } from '../../../../src/core/scheduling';
import { GuildLocaleContext } from '../../../../src/core/i18n';

const INTERVAL = 3_000;

/** A refresh whose completion the test controls. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CardRefreshCoalescer', () => {
  it('edits an idle card at once, then at most once per interval with the latest refresh', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const runs: string[] = [];
    const refresh = (label: string) => async () => {
      runs.push(label);
    };

    cards.request('card', refresh('first'));
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual(['first']);

    for (const label of ['a', 'b', 'c', 'latest']) cards.request('card', refresh(label));
    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(runs).toEqual(['first']);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toEqual(['first', 'latest']);

    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    expect(runs).toEqual(['first', 'latest']);
    expect(cards.size).toBe(0);
  });

  it('allows a leading edit again once the card has been idle for an interval', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const refresh = vi.fn(async () => undefined);

    cards.request('card', refresh);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    cards.request('card', refresh);
    await vi.advanceTimersByTimeAsync(0);

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps one edit in flight per card and runs a request made meanwhile afterwards', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const slow = gate();
    const first = vi.fn(() => slow.opened);
    const second = vi.fn(async () => undefined);

    cards.request('card', first);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    cards.request('card', second);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(second).not.toHaveBeenCalled();

    slow.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('coalesces each card separately', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const a = vi.fn(async () => undefined);
    const b = vi.fn(async () => undefined);

    cards.request('a', a);
    cards.request('b', b);
    await vi.advanceTimersByTimeAsync(0);

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('runs a closing edit after the edit in flight and instead of the pending one', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const order: string[] = [];
    const slow = gate();
    cards.request('card', async () => {
      await slow.opened;
      order.push('open card');
    });
    cards.request('card', async () => {
      order.push('pending redraw');
    });

    const closing = cards.settle('card', async () => {
      order.push('closed card');
      return 'closed';
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([]);

    slow.open();
    await expect(closing).resolves.toBe('closed');
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(order).toEqual(['open card', 'closed card']);
  });

  it('runs requests made after a closing edit no sooner than an interval later', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const late = vi.fn(async () => undefined);

    await cards.settle('card', async () => undefined);
    cards.request('card', late);
    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(late).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('serializes two closing edits of one card', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const order: string[] = [];
    const slow = gate();

    const first = cards.settle('card', async () => {
      await slow.opened;
      order.push('first');
    });
    const second = cards.settle('card', async () => {
      order.push('second');
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([]);
    slow.open();
    await Promise.all([first, second]);

    expect(order).toEqual(['first', 'second']);
  });

  it('passes a failed closing edit to its caller and frees the card', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    await expect(
      cards.settle('card', async () => {
        throw new Error('gone');
      }),
    ).rejects.toThrow('gone');

    const next = vi.fn(async () => undefined);
    await cards.settle('card', next);
    expect(next).toHaveBeenCalled();
  });

  it('reports a failed refresh and keeps coalescing', async () => {
    const onError = vi.fn();
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL, onError });
    const failure = new Error('rate limited');

    cards.request('card', async () => {
      throw failure;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith(failure, 'card');

    const next = vi.fn(async () => undefined);
    cards.request('card', next);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('drops pending refreshes under a prefix, as on plugin shutdown', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const dropped = vi.fn(async () => undefined);
    const kept = vi.fn(async () => undefined);
    cards.request('giveaway-card:1', async () => undefined);
    cards.request('vote-card:1', async () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    cards.request('giveaway-card:1', dropped);
    cards.request('vote-card:1', kept);

    cards.cancelAll('giveaway-card:');
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);

    expect(dropped).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
    expect(cards.size).toBe(0);
  });

  it('never holds the process open', async () => {
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const unref = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: () => void,
      ms?: number,
    ) => {
      const timer = realSetTimeout(callback, ms);
      return Object.assign(timer, { unref: () => (unref(), timer) });
    }) as typeof setTimeout);
    try {
      cards.request('card', async () => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(unref).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('runs a delayed refresh in the guild context it was requested in', async () => {
    const scope = new GuildLocaleContext((guildId) => ({
      language: 'en',
      timeZone: guildId === 'a' ? 'Asia/Taipei' : 'UTC',
    }));
    const cards = new CardRefreshCoalescer({ intervalMs: INTERVAL });
    const zones: string[] = [];

    scope.run('a', () => {
      cards.request('card', async () => undefined);
      cards.request('card', async () => {
        zones.push(scope.current.timeZone);
      });
    });
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(zones).toEqual(['Asia/Taipei']);
  });
});
