import { describe, expect, it, vi } from 'vitest';
import {
  KnownPhaseEstimator,
  ProgressNotifier,
  ProgressTracker,
} from '../../../src/plugins/message-backup/flow/progress';

const clockTracker = (start = 10_000) => {
  const time = { now: start };
  const progress = new ProgressTracker({
    cutoff: new Date(start),
    startedAt: start,
    clock: () => time.now,
  });
  return { time, progress };
};

describe('ProgressTracker validation', () => {
  it('rejects an invalid cutoff', () => {
    expect(() => new ProgressTracker({ cutoff: new Date(Number.NaN) })).toThrow(
      'invalid-progress-cutoff',
    );
  });

  it('rejects totals below committed work and non-integer totals', () => {
    const { progress } = clockTracker();
    progress.commit('history', 5, 's', 1);
    expect(() => progress.setTotal('history', 4)).toThrow('invalid-progress-total');
    expect(() => progress.setTotal('history', 10.5)).toThrow('invalid-progress-total');
  });

  it('keeps an estimated total as a reference only', () => {
    const { progress } = clockTracker();
    progress.setTotal('history', 100, 'estimated', 'messages');
    expect(progress.snapshot().phases.history).toMatchObject({
      quality: 'estimated',
      referenceTotal: 100,
      unit: 'messages',
    });
    expect(progress.snapshot().phases.history.total).toBeUndefined();
  });

  it('defaults an unset total to unknown quality', () => {
    const { progress } = clockTracker();
    progress.setTotal('history', undefined);
    expect(progress.snapshot().phases.history.quality).toBe('unknown');
  });

  it('rejects negative sequences and units', () => {
    const { progress } = clockTracker();
    expect(() => progress.commit('history', 1, 's', -1)).toThrow('invalid-progress-sequence');
    expect(() => progress.commit('history', 1, 's', 1.5)).toThrow('invalid-progress-sequence');
    expect(() => progress.commit('history', -1, 's', 1)).toThrow('invalid-progress-units');
    expect(() => progress.observe('history', 1.5)).toThrow('invalid-progress-units');
    expect(() => progress.setSources(-1)).toThrow('invalid-progress-units');
    expect(() => progress.reactionDiscovered(-1)).toThrow('invalid-progress-units');
    expect(() => progress.reactionCompleted(0.5)).toThrow('invalid-progress-units');
    expect(() => progress.reactionStale(-2)).toThrow('invalid-progress-units');
    expect(() => progress.messageCounts({ scanned: -1 })).toThrow('invalid-progress-units');
  });

  it('rejects seeded rates that are not positive and finite', () => {
    const { progress } = clockTracker();
    expect(() => progress.seedRates('history', [1, 0])).toThrow('invalid-progress-rate');
    expect(() => progress.seedRates('history', [Number.NaN])).toThrow('invalid-progress-rate');
  });

  it('refuses to complete while a phase still has unknown or unfinished work', () => {
    const { progress } = clockTracker();
    expect(() => progress.finish('complete')).toThrow('progress-work-incomplete');
    for (const phase of ['discovery', 'history', 'reactions', 'verification'] as const)
      progress.setTotal(phase, 0);
    progress.finish('complete');
    expect(progress.snapshot().state).toBe('complete');
  });
});

describe('ProgressTracker accounting', () => {
  it('drops a total that falls below newly committed work and observes counters', () => {
    const { progress } = clockTracker();
    progress.setTotal('history', 3);
    progress.observe('history', 4, 2);
    progress.observe('history', 1);
    progress.commit('history', 5, 's', 1);
    const history = progress.snapshot().phases.history;
    expect(history.total).toBeUndefined();
    expect(history).toMatchObject({ scanned: 5, admitted: 3, committed: 5 });
  });

  it('ignores replayed sequences and refuses new streams past the bound', () => {
    const { progress } = clockTracker();
    expect(progress.commit('history', 1, 's', 2)).toBe(true);
    expect(progress.commit('history', 1, 's', 2)).toBe(false);
    expect(progress.commit('history', 1, 's', 1)).toBe(false);
    expect(progress.snapshot().phases.history.committed).toBe(1);
    const restored = progress.checkpoint();
    for (let i = 0; i < 100000; i += 1) restored.acknowledgements[`history:x${i}`] = 0;
    const full = new ProgressTracker({ cutoff: new Date(1000), restored });
    expect(() => full.commit('history', 1, 'new', 0)).toThrow('progress-stream-limit');
    expect(full.commit('history', 1, 's', 5)).toBe(true);
  });

  it('ignores invalid checkpoint timestamps for restored commits', () => {
    const { progress } = clockTracker();
    progress.commit('history', 1, 'a', 1, true, Number.NaN);
    progress.commit('history', 1, 'b', 1, true, -5);
    progress.commit('history', 1, 'c', 1, true);
    expect(progress.snapshot().lastCheckpointAt).toBeUndefined();
    progress.commit('history', 1, 'd', 1, true, 500);
    progress.commit('history', 1, 'e', 1, true, 300);
    expect(progress.snapshot().lastCheckpointAt).toBe(500);
  });

  it('does not advance last progress for empty commits', () => {
    const { time, progress } = clockTracker();
    time.now += 5000;
    progress.commit('history', 0, 's', 1);
    expect(progress.snapshot().lastProgressAt).toBe(10_000);
    progress.commit('history', 2, 's', 2);
    expect(progress.snapshot().lastProgressAt).toBe(15_000);
  });

  it('classifies a failure reason for the snapshot', () => {
    const { progress } = clockTracker();
    progress.finish('failed', 'Missing Access');
    expect(progress.snapshot().reason).toBe('permission');
    const second = clockTracker().progress;
    second.finish('partial', 'disk budget exceeded');
    expect(second.snapshot().reason).toBe('capacity');
    const third = clockTracker().progress;
    third.finish('failed', 'boom');
    expect(third.snapshot().reason).toBe('other');
  });

  it('tracks pause time through finish and clears activity', () => {
    const { time, progress } = clockTracker();
    progress.activity('c1', { step: 'fetching' });
    progress.pause('maintenance');
    progress.pause('maintenance again');
    time.now += 4000;
    progress.finish('cancelled', 'operator');
    time.now += 9000;
    const snapshot = progress.snapshot();
    expect(snapshot.pausedMs).toBe(4000);
    expect(snapshot.elapsedMs).toBe(4000);
    expect(snapshot.activityCount).toBe(0);
    expect(snapshot.estimating).toBe(false);
  });

  it('adds paused time on resume and reports an open pause in snapshots', () => {
    const { time, progress } = clockTracker();
    progress.pause('wait');
    time.now += 2000;
    expect(progress.snapshot().pausedMs).toBe(2000);
    progress.resume();
    expect(progress.snapshot()).toMatchObject({ pausedMs: 2000, state: 'running' });
    progress.resume();
    expect(progress.snapshot().pausedMs).toBe(2000);
  });

  it('sums repeated message counts and bumps progress only for durable work', () => {
    const { time, progress } = clockTracker();
    time.now += 1000;
    progress.messageCounts({ scanned: 2, inserted: 1 });
    expect(progress.snapshot().lastProgressAt).toBe(10_000);
    progress.messageCounts({ scanned: 3, durable: 4 });
    const snapshot = progress.snapshot();
    expect(snapshot.messages).toMatchObject({ scanned: 5, inserted: 1, durable: 4 });
    expect(snapshot.lastProgressAt).toBe(11_000);
  });

  it('counts reaction work and bumps progress only for completed reactions', () => {
    const { time, progress } = clockTracker();
    time.now += 500;
    progress.reactionDiscovered();
    progress.reactionDiscovered(4);
    progress.reactionStale();
    progress.reactionCompleted(0);
    expect(progress.snapshot().lastProgressAt).toBe(10_000);
    progress.reactionCompleted(2);
    const snapshot = progress.snapshot();
    expect(snapshot.reactions).toEqual({ required: 5, completed: 2, stale: 1 });
    expect(snapshot.lastProgressAt).toBe(10_500);
  });

  it('merges extras and substeps into the snapshot', () => {
    const { progress } = clockTracker();
    progress.setPhase('reactions');
    expect(progress.snapshot()).toMatchObject({ phase: 'reactions', substep: 'reactions' });
    progress.setSubstep('history');
    progress.setExtras({ live: { pending: 2, oldestAgeMs: 30, windowMs: 60 } });
    progress.setExtras({ nextRunAt: 99 });
    expect(progress.snapshot()).toMatchObject({
      substep: 'history',
      live: { pending: 2, oldestAgeMs: 30, windowMs: 60 },
      nextRunAt: 99,
    });
  });

  it('restores phase data but clears stale rates and fills missing units', () => {
    const { progress } = clockTracker();
    progress.commit('history', 3, 's', 1);
    const checkpoint = progress.checkpoint();
    checkpoint.phases.history.rates = [9];
    delete (checkpoint.phases.reactions as { unit?: string }).unit;
    delete (checkpoint.phases.history as { unit?: string }).unit;
    const restored = new ProgressTracker({ cutoff: new Date(1), restored: checkpoint });
    const snapshot = restored.snapshot();
    expect(snapshot.phases.history).toMatchObject({ committed: 3, unit: 'messages', rates: [] });
    expect(snapshot.phases.reactions.unit).toBe('documents');
  });
});

describe('ProgressTracker rates and estimates', () => {
  it('records a rate sample per second of running work and bounds the history', () => {
    const { time, progress } = clockTracker();
    for (let i = 0; i < 20; i += 1) {
      time.now += 1000;
      progress.commit('history', 10, 's', i);
    }
    const rates = progress.snapshot().phases.history.rates!;
    expect(rates).toHaveLength(16);
    expect(rates.every((rate) => rate === 0.01)).toBe(true);
  });

  it('does not sample rates while paused', () => {
    const { time, progress } = clockTracker();
    progress.pause('x');
    time.now += 2000;
    progress.commit('history', 10, 's', 1);
    expect(progress.snapshot().phases.history.rates).toEqual([]);
  });

  it('estimates remaining time only from three samples and an exact total', () => {
    const { time, progress } = clockTracker();
    progress.setPhase('history');
    progress.setTotal('history', 1000);
    for (let i = 0; i < 3; i += 1) {
      time.now += 1000;
      progress.commit('history', 100, 's', i);
    }
    const snapshot = progress.snapshot();
    expect(snapshot.phaseEstimate).toMatchObject({
      scope: 'phase',
      phase: 'history',
      confidence: 'low',
      reason: 'observed-phase-throughput',
    });
    expect(snapshot.phaseEstimate!.lowerMs).toBe(Math.round((700 / 0.1) * 0.8));
    expect(snapshot.phaseEstimate!.upperMs).toBe(Math.ceil((700 / 0.1) * 1.25));
    expect(snapshot.estimate).toBeUndefined();
    expect(snapshot.estimating).toBe(true);
  });

  it('reports zero remaining for a finished phase and a run estimate once all phases are known', () => {
    const { time, progress } = clockTracker();
    for (const phase of ['discovery', 'reactions', 'verification'] as const)
      progress.setTotal(phase, 0);
    progress.setTotal('history', 600);
    for (let i = 0; i < 3; i += 1) {
      time.now += 1000;
      progress.commit('history', 100, 's', i);
    }
    const snapshot = progress.snapshot();
    expect(snapshot.estimate).toMatchObject({
      scope: 'run',
      confidence: 'low',
      reason: 'observed-throughput-with-overlap-and-contention',
    });
    expect(snapshot.estimate!.upperMs).toBe(Math.ceil((300 / 0.1) * 1.25));
    expect(snapshot.estimating).toBe(false);
  });

  it('falls back to the caller supplied phase estimate', () => {
    const { progress } = clockTracker();
    const supplied = {
      lowerMs: 1,
      upperMs: 2,
      scope: 'phase' as const,
      confidence: 'low' as const,
      reason: 'currently-known-work-only',
    };
    progress.setCurrentPhaseEstimate(supplied);
    expect(progress.snapshot().phaseEstimate).toMatchObject({ lowerMs: 1, upperMs: 2 });
    progress.setCurrentPhaseEstimate(undefined);
    expect(progress.snapshot().phaseEstimate).toBeUndefined();
  });

  it('keeps seeded rates for estimating and caps them at sixteen', () => {
    const { progress } = clockTracker();
    progress.setPhase('history');
    progress.setTotal('history', 100);
    progress.seedRates(
      'history',
      Array.from({ length: 20 }, () => 0.5),
    );
    expect(progress.snapshot().phases.history.rates).toHaveLength(16);
    expect(progress.snapshot().phaseEstimate).toMatchObject({ phase: 'history' });
  });

  it('suppresses estimates when not running', () => {
    const { progress } = clockTracker();
    progress.setTotal('history', 100);
    progress.seedRates('history', [0.5, 0.5, 0.5]);
    progress.pause('wait');
    expect(progress.snapshot()).toMatchObject({ estimating: false });
    expect(progress.snapshot().phaseEstimate).toBeUndefined();
  });

  it('reports recent throughput only while running with a window of at least a second', () => {
    const { time, progress } = clockTracker();
    progress.commit('history', 10, 's', 1);
    time.now += 500;
    progress.commit('history', 10, 's', 2);
    expect(progress.snapshot().recentThroughput).toBeUndefined();
    time.now += 1000;
    progress.commit('history', 7, 's', 3);
    expect(progress.snapshot().recentThroughput).toMatchObject({ messages: 17, windowMs: 1500 });
    progress.setState('waiting', 'budget');
    expect(progress.snapshot().recentThroughput).toBeUndefined();
  });
});

describe('ProgressTracker report stages', () => {
  it('replaces the phase counters with stage progress and exposes the primary stage', () => {
    const { time, progress } = clockTracker();
    progress.report('verification', 4, 10, 'exact', 'documents', 'reactions', 'main');
    time.now += 1000;
    progress.report('verification', 8, 5, 'exact', 'documents', 'reactions', 'main');
    const snapshot = progress.snapshot();
    expect(snapshot.phase).toBe('verification');
    expect(snapshot.substep).toBe('reactions');
    expect(snapshot.phases.verification).toMatchObject({
      committed: 8,
      total: 8,
      unit: 'documents',
      rates: [0.008],
    });
    expect(snapshot.primary).toMatchObject({ committed: 8, unit: 'documents' });
    expect(snapshot.lastProgressAt).toBe(11_000);
  });

  it('leaves the primary stage unset for other units and unknown totals', () => {
    const { progress } = clockTracker();
    progress.report('history', 0, undefined, 'unknown', 'messages', 'reading', 'main');
    const snapshot = progress.snapshot();
    expect(snapshot.primary).toBeUndefined();
    expect(snapshot.phases.history.total).toBeUndefined();
    expect(snapshot.lastProgressAt).toBe(10_000);
  });

  it('keeps at most sixteen stages and rejects negative counts', () => {
    const { progress } = clockTracker();
    for (let i = 0; i < 20; i += 1)
      progress.report('history', i, 100, 'exact', 'messages', 's', `stream-${i}`);
    expect(() => progress.report('history', -1, 1, 'exact', 'messages', 's', 'x')).toThrow(
      'invalid-progress-units',
    );
    progress.report('history', 3, 100, 'exact', 'messages', 's', 'stream-0');
    expect(progress.snapshot().phases.history.committed).toBe(3);
  });

  it('sets waiting and cancelling states with a reason', () => {
    const { progress } = clockTracker();
    progress.setState('cancelling', 'operator request');
    expect(progress.snapshot()).toMatchObject({ state: 'cancelling', reason: 'other' });
  });
});

describe('ProgressTracker activities and gaps', () => {
  it('merges updates, keeps the start time and clears wait data outside the waiting step', () => {
    const { time, progress } = clockTracker();
    progress.activity('c1', { name: 'general', step: 'waiting', waitSince: 1, retryAt: 2 });
    time.now += 1000;
    progress.activity('c1', { step: 'reactions', reactionUsers: 3, reactionPages: 1 });
    time.now += 1000;
    progress.activity('c1', { step: 'fetching', scanned: 9, pageProcessed: 1, pageTotal: 2 });
    const [activity] = progress.activityDetails();
    expect(activity).toMatchObject({
      sourceId: 'c1',
      name: 'general',
      step: 'fetching',
      scanned: 9,
      startedAt: 10_000,
      updatedAt: 12_000,
    });
    expect(activity!.waitSince).toBeUndefined();
    expect(activity!.reactionUsers).toBeUndefined();
    expect(activity!.pageTotal).toBeUndefined();
  });

  it('defaults a new activity to processing and its source id as the name', () => {
    const { progress } = clockTracker();
    progress.activity('c9', {});
    expect(progress.activityDetails()[0]).toMatchObject({
      name: 'c9',
      step: 'processing',
      scanned: 0,
    });
  });

  it('removes an activity when updated with undefined or when its source completes', () => {
    const { time, progress } = clockTracker();
    progress.activity('a', { step: 'fetching' });
    progress.activity('b', { step: 'fetching' });
    progress.activity('a', undefined);
    expect(progress.activityDetails().map((a) => a.sourceId)).toEqual(['b']);
    time.now += 100;
    progress.completeSource('b');
    progress.completeSource('b');
    expect(progress.activityDetails()).toEqual([]);
    expect(progress.snapshot().sources).toMatchObject({ completed: 1 });
  });

  it('orders snapshot activities with active work first and sorts details by start', () => {
    const { time, progress } = clockTracker();
    progress.activity('w', { step: 'waiting' });
    time.now += 10;
    progress.activity('b', { step: 'fetching' });
    time.now += 10;
    progress.activity('a', { step: 'fetching' });
    time.now += 10;
    progress.activity('z', { step: 'waiting' });
    const snapshot = progress.snapshot();
    expect(snapshot.activities.map((a) => a.sourceId)).toEqual(['a', 'b', 'z']);
    expect(snapshot.activityCount).toBe(4);
    expect(progress.activityDetails().map((a) => a.sourceId)).toEqual(['w', 'b', 'a', 'z']);
  });

  it('reports a waiting state when every active source is waiting', () => {
    const { progress } = clockTracker();
    progress.activity('w', { step: 'waiting' });
    expect(progress.snapshot().state).toBe('waiting');
    progress.activity('x', { step: 'fetching' });
    expect(progress.snapshot().state).toBe('running');
  });

  it('evicts the stalest waiting entry at the bound and logs at most once per minute', () => {
    const warn = vi.fn();
    const time = { now: 1000 };
    const progress = new ProgressTracker({
      cutoff: new Date(1000),
      startedAt: 1000,
      clock: () => time.now,
      logger: { warn },
      jobId: 'job-1',
    });
    for (let i = 0; i < 64; i += 1) {
      progress.activity(`s${i}`, { step: i === 5 ? 'waiting' : 'fetching' });
      time.now += 1;
    }
    progress.activity('new1', { step: 'fetching' });
    expect(progress.activityDetails().some((a) => a.sourceId === 's5')).toBe(false);
    expect(progress.activityDetails()).toHaveLength(64);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({
      jobId: 'job-1',
      evictedSourceId: 's5',
      evictedStep: 'waiting',
      evictedActivities: 1,
    });
    progress.activity('new2', { step: 'fetching' });
    expect(progress.activityDetails().some((a) => a.sourceId === 's0')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    time.now += 60_000;
    progress.activity('new3', { step: 'fetching' });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1]![0]).toMatchObject({ evictedActivities: 3 });
  });

  it('evicts quietly without a logger and updates existing entries at the bound', () => {
    const progress = new ProgressTracker({ cutoff: new Date(1000), startedAt: 1000 });
    for (let i = 0; i < 64; i += 1) progress.activity(`s${i}`, { step: 'fetching' });
    progress.activity('s3', { step: 'reactions' });
    expect(progress.activityDetails()).toHaveLength(64);
    progress.activity('extra', { step: 'fetching' });
    expect(progress.activityDetails()).toHaveLength(64);
  });

  it('keeps gaps keyed by source and reason with sanitized names', () => {
    const { progress } = clockTracker();
    progress.gap({ sourceId: 'c1', reason: 'permission', name: 'secret\nname' });
    progress.gap({ sourceId: 'c1', reason: 'permission', name: 'again' });
    progress.gap({ reason: 'other' });
    const gaps = progress.gapDetails();
    expect(gaps).toHaveLength(2);
    expect(gaps[0]!.name).not.toContain('\n');
    expect(gaps[1]).toEqual({ reason: 'other' });
    expect(progress.snapshot().gapCount).toBe(2);
  });

  it('refuses gaps and completed sources past their bounds', () => {
    const { progress } = clockTracker();
    for (let i = 0; i < 10000; i += 1) progress.gap({ sourceId: `c${i}`, reason: 'other' });
    expect(() => progress.gap({ sourceId: 'more', reason: 'other' })).toThrow('scope-gap bound');
    progress.gap({ sourceId: 'c1', reason: 'other', name: 'updated' });
    for (let i = 0; i < 100000; i += 1) progress.completeSource(`d${i}`);
    expect(() => progress.completeSource('overflow')).toThrow('completed-source bound');
    progress.completeSource('d1');
  });
});

describe('ProgressNotifier', () => {
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  it('sends the latest value immediately and delays later ones by the interval', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async () => undefined);
      const notifier = new ProgressNotifier<number>(send, 1000);
      await notifier.update(1);
      await flush();
      expect(send).toHaveBeenCalledWith(1);
      await notifier.update(2);
      await notifier.update(3);
      expect(notifier.snapshot()).toMatchObject({ pending: 1 });
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(3);
      await notifier.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bypasses the interval for urgent values', async () => {
    const send = vi.fn(async (_value: number) => undefined);
    const notifier = new ProgressNotifier<number>(send, 60_000);
    await notifier.update(1);
    await notifier.drain();
    await notifier.update(2, true);
    await notifier.drain();
    expect(send.mock.calls.map((call) => call[0])).toEqual([1, 2]);
    await notifier.stop();
  });

  it('backs off after failures and resends the same value, then resets', async () => {
    vi.useFakeTimers();
    try {
      const send = vi
        .fn<(value: string) => Promise<void>>()
        .mockRejectedValueOnce(new Error('discord down'))
        .mockResolvedValue(undefined);
      const notifier = new ProgressNotifier<string>(send, 10);
      await notifier.update('a');
      await flush();
      expect(notifier.snapshot()).toEqual({ pending: 1, sending: false, failures: 1 });
      await notifier.update('b');
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith('b');
      expect(notifier.snapshot()).toEqual({ pending: 0, sending: false, failures: 0 });
      await notifier.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the failed value when nothing newer arrived and drain retries it', async () => {
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValue(undefined);
    const notifier = new ProgressNotifier<string>(send, 10);
    await notifier.update('only');
    await flush();
    expect(notifier.snapshot().pending).toBe(1);
    await notifier.drain();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith('only');
    expect(notifier.snapshot().pending).toBe(0);
    await notifier.stop();
  });

  it('ignores updates after stop and drops pending work', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async () => undefined);
      const notifier = new ProgressNotifier<number>(send, 1000);
      await notifier.update(1);
      await flush();
      await notifier.update(2);
      await notifier.stop();
      await notifier.update(3);
      await vi.advanceTimersByTimeAsync(5000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(notifier.snapshot().pending).toBe(0);
      await notifier.drain();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('KnownPhaseEstimator', () => {
  it('estimates only after three samples and while work remains', () => {
    const time = { now: 0 };
    const estimator = new KnownPhaseEstimator('history', 1000, () => time.now);
    for (let i = 0; i < 2; i += 1) {
      time.now += 1000;
      estimator.commit(100);
    }
    expect(estimator.snapshot()).toBeUndefined();
    time.now += 1000;
    estimator.commit(100);
    expect(estimator.snapshot()).toMatchObject({
      scope: 'phase',
      phase: 'history',
      reason: 'currently-known-work-only',
      lowerMs: Math.round((700 / 0.1) * 0.8),
      upperMs: Math.ceil((700 / 0.1) * 1.25),
    });
    expect(estimator.speedSamples()).toEqual([0.1, 0.1, 0.1]);
  });

  it('drops the total when completed work exceeds it and when no total is known', () => {
    const time = { now: 0 };
    const estimator = new KnownPhaseEstimator('history', 5, () => time.now, [1, 1, 1]);
    estimator.commit(6);
    expect(estimator.snapshot()).toBeUndefined();
    const unknown = new KnownPhaseEstimator('history', undefined, () => time.now, [1, 1, 1]);
    expect(unknown.snapshot()).toBeUndefined();
  });

  it('returns nothing once the work is complete', () => {
    const estimator = new KnownPhaseEstimator('history', 3, () => 0, [1, 1, 1]);
    expect(estimator.snapshot()).toBeDefined();
    estimator.commit(3);
    expect(estimator.snapshot()).toBeUndefined();
  });

  it('filters invalid prior rates, caps samples and rejects bad units', () => {
    const time = { now: 0 };
    const prior = [Number.NaN, -1, 0, ...Array.from({ length: 20 }, () => 2)];
    const estimator = new KnownPhaseEstimator('history', 100, () => time.now, prior);
    expect(estimator.speedSamples()).toHaveLength(16);
    time.now += 1000;
    estimator.commit(10);
    expect(estimator.speedSamples()).toHaveLength(16);
    expect(estimator.speedSamples().at(-1)).toBe(0.01);
    expect(() => estimator.commit(-1)).toThrow('invalid-progress-units');
    expect(() => estimator.commit(0.5)).toThrow('invalid-progress-units');
  });

  it('accumulates commits that arrive faster than a second into one sample', () => {
    const time = { now: 0 };
    const estimator = new KnownPhaseEstimator('history', 100, () => time.now);
    time.now += 400;
    estimator.commit(4);
    time.now += 600;
    estimator.commit(6);
    expect(estimator.speedSamples()).toEqual([0.01]);
  });
});
