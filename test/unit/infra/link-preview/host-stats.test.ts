/**
 * Unit tests for the per-host proxy counters: how each answer is counted and
 * that a drain hands out deltas.
 */
import { describe, expect, it } from 'vitest';

import { createHostStats } from '../../../../src/infra/link-preview';

describe('createHostStats', () => {
  it('counts each answer kind, and time only for probes that were answered', () => {
    const stats = createHostStats();
    stats.record('threads', 'a.example', 'video', 400);
    stats.record('threads', 'a.example', 'image', 600.4);
    stats.record('threads', 'a.example', 'weak-image', 100);
    stats.record('threads', 'a.example', 'text', 100);
    stats.record('threads', 'a.example', 'unusable', 300);
    stats.record('threads', 'a.example', 'failed', 6000);
    stats.record('threads', 'a.example', 'benched', 0);

    expect(stats.drain()).toEqual([
      {
        provider: 'threads',
        hosts: [
          {
            host: 'a.example',
            asked: 6,
            video: 1,
            image: 1,
            weakImage: 1,
            text: 1,
            unusable: 1,
            failed: 1,
            benched: 1,
            answerMs: 1500,
          },
        ],
      },
    ]);
  });

  it('keeps providers and hosts apart, in first-seen order', () => {
    const stats = createHostStats();
    stats.record('threads', 'b.example', 'video', 1);
    stats.record('instagram', 'a.example', 'video', 1);
    stats.record('threads', 'a.example', 'failed', 1);

    const report = stats.drain();
    expect(report.map((r) => r.provider)).toEqual(['threads', 'instagram']);
    expect(report[0]?.hosts.map((h) => h.host)).toEqual(['b.example', 'a.example']);
  });

  it('lists declared hosts in declared order, whichever answers first', () => {
    const stats = createHostStats();
    stats.declare('threads', ['a.example', 'b.example', 'c.example']);
    stats.record('threads', 'c.example', 'video', 1);
    stats.record('threads', 'a.example', 'failed', 1);

    const hosts = stats.drain()[0]?.hosts;
    expect(hosts?.map((h) => h.host)).toEqual(['a.example', 'b.example', 'c.example']);
    expect(hosts?.[1]).toMatchObject({ asked: 0, benched: 0 });
  });

  it('drains deltas: a second drain without traffic is empty', () => {
    const stats = createHostStats();
    stats.record('threads', 'a.example', 'video', 1);
    expect(stats.drain()).toHaveLength(1);
    expect(stats.drain()).toEqual([]);
    stats.record('threads', 'a.example', 'failed', 1);
    expect(stats.drain()[0]?.hosts[0]).toMatchObject({ asked: 1, video: 0, failed: 1 });
  });
});
