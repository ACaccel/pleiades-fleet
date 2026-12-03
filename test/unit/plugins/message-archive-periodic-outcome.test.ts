import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchivePeriodicRun } from '../../../src/core/archive/types';
import {
  periodicSummary,
  scannedPassResult,
  thrownPassResult,
} from '../../../src/plugins/message-backup/runtime/periodic-outcome';

const run = (overrides: Partial<ArchivePeriodicRun> = {}): ArchivePeriodicRun =>
  ({
    _id: 'current',
    runId: 'periodic:1',
    cutoff: 5_000,
    full: false,
    status: 'running',
    ...overrides,
  }) as ArchivePeriodicRun;
const scan = (
  status: 'complete' | 'partial' | 'cancelled',
  issues: string[] = [],
  counts: Record<string, number> = { channels: 2, scanned: 10, written: 3, other: 1 },
) => ({ status, counts, details: {}, issues, gaps: ['gap'] });

describe('periodic pass outcome', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(9_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('summarizes a run with its range and finish time', () => {
    expect(periodicSummary(run({ coverageFrom: 1_000 }), 'running', 6_000, 0, undefined)).toEqual({
      status: 'running',
      full: false,
      cutoff: 5_000,
      coverageFrom: 1_000,
      startedAt: 6_000,
      finishedAt: 9_000,
      gapCount: 0,
    });
    expect(periodicSummary(run(), 'failed', 6_000, 1, 'other')).toMatchObject({ reason: 'other' });
  });

  it('completes a scan that reached its end, with its counts', () => {
    expect(scannedPassResult(run(), scan('complete'), false, 6_000)).toEqual({
      outcome: { kind: 'complete' },
      summary: expect.objectContaining({
        status: 'complete',
        gapCount: 1,
        channels: 2,
        scanned: 10,
        written: 3,
      }),
    });
  });

  it('treats an unblocked partial scan as interrupted', () => {
    const pass = scannedPassResult(run(), scan('partial', [], {}), false, 6_000);
    expect(pass.outcome).toEqual({ kind: 'interrupted' });
    expect(pass.summary).toMatchObject({ status: 'cancelled' });
    expect(pass.summary).not.toHaveProperty('channels');
  });

  it('classifies a blocked scan by its first issue', () => {
    const pass = scannedPassResult(run(), scan('partial', ['1: Error: boom']), true, 6_000);
    expect(pass.outcome).toEqual({ kind: 'partial' });
    expect(pass.reason).toBeDefined();
    expect(pass.summary).toMatchObject({ status: 'partial', reason: pass.reason });
  });

  it('keeps a thrown interruption neutral', () => {
    expect(thrownPassResult(run(), new Error('stop'), true, 2, 6_000)).toEqual({
      outcome: { kind: 'interrupted' },
      summary: expect.objectContaining({ status: 'cancelled' }),
    });
    expect(thrownPassResult(undefined, new Error('stop'), true, 2, 6_000)).toEqual({
      outcome: { kind: 'interrupted' },
    });
  });

  it('backs off a thrown failure and keeps its error', () => {
    const error = new Error('db down');
    const pass = thrownPassResult(run(), error, false, 3, 6_000);
    expect(pass).toMatchObject({
      outcome: { kind: 'failed', consecutiveFailures: 3 },
      error,
      summary: { status: 'failed' },
    });
    expect(thrownPassResult(undefined, error, false, 1, 6_000)).not.toHaveProperty('summary');
  });
});
