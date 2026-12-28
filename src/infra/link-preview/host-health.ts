/**
 * Remembers which embed-proxy hosts keep failing, so a dead one is left out
 * of the probe instead of holding every link for its full timeout.
 *
 * A post without video waits for every host it asks, because any of them may
 * hold the video. One host that hangs therefore delays all such posts by the
 * timeout for as long as it stays in the list. After
 * {@link FAILURES_TO_BENCH} consecutive transient failures (timeout, 5xx,
 * dropped connection) a host is benched for {@link BENCH_MS}; when the bench
 * ends it is asked again, and a single further failure benches it at once.
 * Any considered answer, a 404 or a placeholder included, clears the count:
 * the host is reachable, and what it says about one post says nothing about
 * the next.
 *
 * State is in memory and per provider: a restart forgets it, which costs at
 * most a few slow previews before the host is benched again.
 */

/** Consecutive transient failures before a host is benched. */
const FAILURES_TO_BENCH = 3;

/** How long a benched host is left out before it is asked again. */
const BENCH_MS = 10 * 60 * 1000;

interface HostState {
  failures: number;
  benchedUntil: number;
}

/** What {@link HostHealth.record} observed, for the caller to log. */
type HostHealthChange = 'benched' | 'recovered' | undefined;

export interface HostHealth {
  /**
   * The hosts of `hosts` worth asking now, in the same order. When every
   * host is benched the whole list is returned: a link is never skipped
   * without having asked anyone.
   */
  available(hosts: readonly string[]): readonly string[];
  /**
   * Record one probe of `host`. Returns `benched` the first time a healthy
   * host is benched and `recovered` when a host that was benched answers
   * again; a repeat benching of the same outage returns `undefined`.
   */
  record(host: string, transientFailure: boolean): HostHealthChange;
}

export const createHostHealth = (now: () => number = Date.now): HostHealth => {
  const states = new Map<string, HostState>();
  /** Hosts whose current outage has already been reported. */
  const reported = new Set<string>();

  return {
    available(hosts): readonly string[] {
      const nowMs = now();
      const open = hosts.filter((host) => (states.get(host)?.benchedUntil ?? 0) <= nowMs);
      return open.length > 0 ? open : hosts;
    },

    record(host, transientFailure): HostHealthChange {
      if (!transientFailure) {
        states.delete(host);
        return reported.delete(host) ? 'recovered' : undefined;
      }
      const state = states.get(host) ?? { failures: 0, benchedUntil: 0 };
      state.failures += 1;
      states.set(host, state);
      if (state.failures < FAILURES_TO_BENCH) return undefined;
      state.benchedUntil = now() + BENCH_MS;
      if (reported.has(host)) return undefined;
      reported.add(host);
      return 'benched';
    },
  };
};
