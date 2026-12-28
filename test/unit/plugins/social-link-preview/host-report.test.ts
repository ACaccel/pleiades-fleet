/**
 * Unit tests for the hourly proxy report: when a line is written and what it
 * carries. The line shape is what the operator digest parses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHostStats } from '../../../../src/infra/link-preview';
import { HostReporter } from '../../../../src/plugins/social-link-preview/internal/host-report';
import { spyLogger } from '../../../fixtures/runtime';

const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-12-06T15:20:00.000Z');
const HEADLINE = 'social-link-preview: proxy host report';

describe('HostReporter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes one line per source with traffic on the hour, then starts over', () => {
    const stats = createHostStats();
    const logger = spyLogger();
    const reporter = new HostReporter(stats, logger);
    reporter.start();
    stats.record('threads', 'a.example', 'video', 500);
    stats.record('instagram', 'b.example', 'failed', 6000);

    // Started at 15:20, so the first report is due at 16:00, not an hour later.
    vi.advanceTimersByTime(40 * 60 * 1000 - 1);
    expect(logger.info).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith(
      {
        provider: 'threads',
        since: '2026-12-06T15:20:00.000Z',
        hosts: [expect.objectContaining({ host: 'a.example', asked: 1, video: 1, answerMs: 500 })],
      },
      HEADLINE,
    );

    // Nothing new in the next hour: no line.
    vi.advanceTimersByTime(HOUR);
    expect(logger.info).toHaveBeenCalledTimes(2);

    // The interval of a later line starts at the report before it, quiet or not.
    stats.record('threads', 'a.example', 'video', 500);
    vi.advanceTimersByTime(HOUR);
    expect(logger.info).toHaveBeenLastCalledWith(
      expect.objectContaining({ since: '2026-12-06T17:00:00.000Z' }),
      HEADLINE,
    );
    reporter.stop();
  });

  it('writes what is pending when stopped, and nothing after', () => {
    const stats = createHostStats();
    const logger = spyLogger();
    const reporter = new HostReporter(stats, logger);
    reporter.start();
    stats.record('threads', 'a.example', 'image', 300);

    reporter.stop();
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: 'threads', since: '2026-12-06T15:20:00.000Z' }),
      HEADLINE,
    );
    stats.record('threads', 'a.example', 'image', 300);
    vi.advanceTimersByTime(2 * HOUR);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('keeps one timer when started twice and writes nothing without traffic', () => {
    const logger = spyLogger();
    const reporter = new HostReporter(createHostStats(), logger);
    reporter.start();
    reporter.start();
    expect(vi.getTimerCount()).toBe(1);
    reporter.stop();
    expect(logger.info).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
