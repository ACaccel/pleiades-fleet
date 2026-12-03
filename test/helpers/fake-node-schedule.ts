/**
 * Stand-in for `node-schedule` so a test sees what was scheduled without
 * waiting for a real timer. Install it with
 *
 *   vi.mock('node-schedule', async () => (await import('<path>/fake-node-schedule')).fakeNodeSchedule);
 *
 * and import `scheduled` from this module: each `scheduleJob` call appends
 * `{ when, run, cancel }`, so a test fires `run()` itself and asserts that
 * `cancel` was called. Clear `scheduled` in `afterEach`.
 */
import { vi, type Mock } from 'vitest';

export interface ScheduledJob {
  readonly when: Date;
  readonly run: () => void;
  readonly cancel: Mock;
}

export const scheduled: ScheduledJob[] = [];

export const fakeNodeSchedule = {
  default: {
    scheduleJob: (when: Date, run: () => void): ScheduledJob => {
      const job = { when, run, cancel: vi.fn() };
      scheduled.push(job);
      return job;
    },
  },
};
