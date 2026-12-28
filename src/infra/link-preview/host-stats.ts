/**
 * Counts what each embed-proxy host answered, so an operator can see a
 * source going bad while its fallbacks still hide it from the channel.
 *
 * Every link asks all of a source's hosts, so real traffic is the check: no
 * extra request is made. Counters are deltas since the last
 * {@link HostStats.drain}; the consumer logs each drain and a reader sums the
 * lines, which stays correct across restarts.
 */

/**
 * What one probe came to. `unusable` is an answer with nothing to show: a
 * login wall, a not-found page, a 4xx, a redirect back to the source.
 * `failed` is no answer: a timeout, a 5xx or a dropped connection.
 * `benched` is a probe not sent because the host kept failing.
 */
type HostAnswer = 'video' | 'image' | 'weak-image' | 'text' | 'unusable' | 'failed' | 'benched';

/** One host's counters over a drain interval. */
interface HostStatsRow {
  readonly host: string;
  /** Probes sent; excludes the benched ones. */
  readonly asked: number;
  readonly video: number;
  readonly image: number;
  readonly weakImage: number;
  readonly text: number;
  readonly unusable: number;
  readonly failed: number;
  readonly benched: number;
  /** Total time of the probes that got an answer, for an average. */
  readonly answerMs: number;
}

/** One source's rows, hosts in the order they were first seen. */
export interface HostStatsReport {
  readonly provider: string;
  readonly hosts: readonly HostStatsRow[];
}

export interface HostStats {
  /**
   * Name a source's hosts in configured order before their answers arrive, so
   * a report lists them that way and not in the order they happened to answer.
   */
  declare(provider: string, hosts: readonly string[]): void;
  record(provider: string, host: string, answer: HostAnswer, elapsedMs: number): void;
  /** The counters since the last drain, then reset; empty without traffic. */
  drain(): readonly HostStatsReport[];
}

type MutableRow = { -readonly [K in keyof HostStatsRow]: HostStatsRow[K] };

const FIELD: Readonly<Record<HostAnswer, Exclude<keyof HostStatsRow, 'host'>>> = {
  video: 'video',
  image: 'image',
  'weak-image': 'weakImage',
  text: 'text',
  unusable: 'unusable',
  failed: 'failed',
  benched: 'benched',
};

export const createHostStats = (): HostStats => {
  let providers = new Map<string, Map<string, MutableRow>>();

  const rowOf = (provider: string, host: string): MutableRow => {
    let rows = providers.get(provider);
    if (rows === undefined) {
      rows = new Map();
      providers.set(provider, rows);
    }
    let row = rows.get(host);
    if (row === undefined) {
      row = {
        host,
        asked: 0,
        video: 0,
        image: 0,
        weakImage: 0,
        text: 0,
        unusable: 0,
        failed: 0,
        benched: 0,
        answerMs: 0,
      };
      rows.set(host, row);
    }
    return row;
  };

  return {
    declare(provider, hosts): void {
      for (const host of hosts) rowOf(provider, host);
    },

    record(provider, host, answer, elapsedMs): void {
      const row = rowOf(provider, host);
      row[FIELD[answer]] += 1;
      if (answer === 'benched') return;
      row.asked += 1;
      if (answer !== 'failed') row.answerMs += Math.max(0, Math.round(elapsedMs));
    },

    drain(): readonly HostStatsReport[] {
      const drained = providers;
      providers = new Map();
      return [...drained].map(([provider, rows]) => ({ provider, hosts: [...rows.values()] }));
    },
  };
};
