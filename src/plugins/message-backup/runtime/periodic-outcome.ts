import { archiveGapReason } from './scan-contract';
import type { ArchiveScanResult } from './scan-contract';
import type { PeriodicPassResult } from './periodic-pass';
import type { ArchivePeriodicRun } from '../../../core/archive/types';
import type { ArchivePeriodicSummary } from '../../../core/archive/schedule';

/** The summary of a periodic pass as of now, for the schedule panel. */
export const periodicSummary = (
  run: ArchivePeriodicRun,
  status: ArchivePeriodicSummary['status'],
  startedAt: number,
  gapCount: number,
  reason: ArchivePeriodicSummary['reason'],
): ArchivePeriodicSummary => ({
  status,
  full: run.full,
  cutoff: run.cutoff,
  ...(run.coverageFrom === undefined ? {} : { coverageFrom: run.coverageFrom }),
  startedAt,
  finishedAt: Date.now(),
  gapCount,
  ...(reason === undefined ? {} : { reason }),
});

const pickCount = <K extends 'channels' | 'scanned' | 'written'>(
  counts: Readonly<Record<string, number>>,
  key: K,
): Partial<Record<K, number>> => {
  const value = counts[key];
  return typeof value === 'number' ? ({ [key]: value } as Partial<Record<K, number>>) : {};
};

/**
 * The result of a pass whose scan returned: complete, interrupted (stopped before
 * its end) or partial (`blocked` by failures, classified by the first issue).
 */
export const scannedPassResult = (
  run: ArchivePeriodicRun,
  result: Omit<ArchiveScanResult, 'interruption'>,
  blocked: boolean,
  startedAt: number,
): PeriodicPassResult => {
  const summary = (
    status: ArchivePeriodicSummary['status'],
    reason?: ArchivePeriodicSummary['reason'],
  ): ArchivePeriodicSummary => ({
    ...periodicSummary(run, status, startedAt, result.gaps.length, reason),
    ...pickCount(result.counts, 'channels'),
    ...pickCount(result.counts, 'scanned'),
    ...pickCount(result.counts, 'written'),
  });
  if (result.status === 'complete')
    return { outcome: { kind: 'complete' }, summary: summary('complete') };
  if (!blocked) return { outcome: { kind: 'interrupted' }, summary: summary('cancelled') };
  const reason = archiveGapReason(result.issues[0] ?? '');
  return { outcome: { kind: 'partial' }, reason, summary: summary('partial', reason) };
};

/**
 * The result of a pass that threw. An interrupted pass is neutral; any other
 * failure backs off by `consecutiveFailures`. Without a `run` the pass failed
 * before its run began and has no summary.
 */
export const thrownPassResult = (
  run: ArchivePeriodicRun | undefined,
  error: unknown,
  interrupted: boolean,
  consecutiveFailures: number,
  startedAt: number,
): PeriodicPassResult => {
  if (interrupted)
    return {
      outcome: { kind: 'interrupted' },
      ...(run === undefined
        ? {}
        : { summary: periodicSummary(run, 'cancelled', startedAt, 0, undefined) }),
    };
  const reason = archiveGapReason(String(error));
  return {
    outcome: { kind: 'failed', consecutiveFailures },
    error,
    reason,
    ...(run === undefined ? {} : { summary: periodicSummary(run, 'failed', startedAt, 0, reason) }),
  };
};
