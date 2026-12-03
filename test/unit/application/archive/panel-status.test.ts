import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createDefaultTranslator, type Translator } from '../../../../src/core/i18n';
import type { ArchiveSchedule } from '../../../../src/core/archive/schedule';
import type { ArchiveFullBackupJob, ArchivePeriodicRun } from '../../../../src/core/archive/types';
import type { ArchiveStatus } from '../../../../src/application/archive/control';
import {
  renderArchiveSchedule,
  renderArchiveStatus,
} from '../../../../src/application/archive/panel-status';
import { ProgressTracker } from '../../../../src/plugins/message-backup/flow/progress';
import { expectArchivePanel, panelColor, panelText } from '../../../helpers/archive-panel';

const NOW = 1_700_000_200_000;
let t: Translator;
beforeAll(async () => {
  t = await createDefaultTranslator({
    localesDir: path.resolve(__dirname, '../../../../src/i18n/locales'),
    fallbackLocale: 'en',
  });
});
const label = (key: string, params?: Record<string, string | number>): string =>
  t.t(`replies:archive.${key}`, params);

const schedule = (overrides: Partial<ArchiveSchedule> = {}): ArchiveSchedule => ({
  enabled: true,
  intervalMs: 3_600_000,
  nextRunAt: NOW + 60_000,
  running: false,
  revision: 1,
  pauseVersion: 0,
  ...overrides,
});
const backup = (overrides: Partial<ArchiveFullBackupJob> = {}): ArchiveFullBackupJob => ({
  jobId: '1:00000000-0000-4000-8000-000000000000',
  requestId: 'request',
  guildId: '1',
  command: 'full-backup',
  options: { cutoff: 1_700_000_000_000 },
  status: 'running',
  cancelRequested: false,
  createdAt: 1_700_000_000_000,
  startedAt: 1_700_000_000_000,
  ...overrides,
});
const status = (overrides: Partial<ArchiveStatus> = {}): ArchiveStatus => ({
  schedule: schedule(),
  coverage: { readable: 0, gaps: { denied: 0, deleted: 0, unknown: 0 } },
  inbox: { pending: 0, dead: 0 },
  ...overrides,
});
const pass = (sources: number | undefined): ArchivePeriodicRun => {
  const tracker = new ProgressTracker({ cutoff: new Date(0), work: 'periodic' });
  if (sources !== undefined) tracker.setSources(sources);
  return {
    _id: 'run',
    runId: 'run',
    cutoff: 1_700_000_000_000,
    full: false,
    status: 'running',
    progress: tracker.snapshot(),
    passStartedAt: NOW - 90_000,
  };
};
const render = (current: ArchiveStatus, used?: number) => {
  const panel = renderArchiveStatus(t, current, used, NOW);
  expectArchivePanel(panel);
  return panelText(panel);
};

describe('archive status lines', () => {
  it('says so when no full backup ever ran, and shows the finished one with its time', () => {
    expect(render(status())).toContain(label('status_backup_none'));
    const finished = render(
      status({
        fullBackup: backup({ status: 'complete', result: { gaps: [] }, finishedAt: NOW - 1000 }),
      }),
    );
    expect(finished).toContain(label('backup_state_complete'));
    expect(finished).toContain('<t:1700000199:');
    const unfinished = render(
      status({ fullBackup: backup({ status: 'cancelled', createdAt: NOW - 5000 }) }),
    );
    expect(unfinished).toContain(`<t:${String(Math.floor((NOW - 5000) / 1000))}:`);
  });

  it('shows an active backup with unknown totals and counts its elapsed time from creation when not started', () => {
    const text = render(status({ fullBackup: backup({ startedAt: undefined }) }));
    expect(text).toContain(label('backup_state_running'));
    expect(text).toContain(label('value_unknown'));
    expect(text).toContain(label('periodic_paused'));
  });

  it('shows a running periodic pass with its sources and elapsed time', () => {
    const known = render(status({ schedule: schedule({ running: true }), periodicRun: pass(8) }));
    expect(known).toMatch(/running · 0\/8 channels · ran /);
    expect(known).toContain('🔵');
    const unknown = render(
      status({ schedule: schedule({ running: true }), periodicRun: pass(undefined) }),
    );
    expect(unknown).toContain(label('value_unknown'));
    const unstamped = render(
      status({
        schedule: schedule({ running: true }),
        periodicRun: { ...pass(2), passStartedAt: undefined },
      }),
    );
    expect(unstamped).toMatch(/running · 0\/2 channels · ran /);
  });

  it('describes an idle schedule: enabled or not, last and next run', () => {
    const idle = render(status({ schedule: schedule({ lastCompletedAt: NOW - 3_600_000 }) }));
    expect(idle).toContain(label('schedule_enabled'));
    expect(idle).toContain(
      label('status_periodic_next', { next: `<t:${String((NOW + 60_000) / 1000)}:f>` }),
    );
    expect(idle).toContain(
      'last complete <t:1700000200:f>'.replace('1700000200', String((NOW - 3_600_000) / 1000)),
    );
    const never = render(status({ schedule: schedule({ enabled: false, nextRunAt: null }) }));
    expect(never).toContain(label('schedule_disabled'));
    expect(never).toContain(`last complete ${label('value_never')}`);
    expect(never).not.toContain('next <t:');
    // A pass that is not running as the schedule says shows the idle lines.
    const stale = render(status({ periodicRun: pass(3) }));
    expect(stale).toContain(label('schedule_enabled'));
  });

  it('marks coverage by its gaps', () => {
    expect(render(status())).toContain(label('status_coverage_none'));
    const clean = render(
      status({ coverage: { readable: 5, gaps: { denied: 0, deleted: 0, unknown: 0 } } }),
    );
    expect(clean).toContain('🟢');
    const gaps = render(
      status({ coverage: { readable: 5, gaps: { denied: 2, deleted: 0, unknown: 1 } } }),
    );
    expect(gaps).toContain('🟡');
    expect(gaps).toContain(label('coverage_denied', { number: '2' }));
    expect(gaps).toContain(label('coverage_unknown', { number: '1' }));
    expect(gaps).not.toContain(label('coverage_deleted', { number: '0' }));
    const onlyGaps = render(
      status({ coverage: { readable: 0, gaps: { denied: 0, deleted: 3, unknown: 0 } } }),
    );
    expect(onlyGaps).toContain(label('coverage_deleted', { number: '3' }));
  });

  it('warns about abandoned live events and about storage near the budget', () => {
    const dead = render(
      status({ inbox: { pending: 1, dead: 4 }, continuity: { continuousSince: NOW - 1000 } }),
    );
    expect(dead).toContain('🟡');
    const healthy = render(
      status({
        continuity: { continuousSince: NOW - 86_400_000 },
        host: { usedBytes: 50, budgetBytes: 100, measuredAt: NOW },
      }),
    );
    expect(healthy).not.toContain('🟡');
    const full = render(
      status({
        continuity: { continuousSince: NOW - 1000 },
        host: { usedBytes: 90, budgetBytes: 100, measuredAt: NOW },
      }),
      1024,
    );
    expect(full).toContain('🟡');
    expect(full).toContain('90 / 100 B');
  });

  it('uses the unknown placeholder where nothing is measured', () => {
    const text = render(status());
    expect(text.match(new RegExp(label('value_unknown'), 'g'))?.length).toBeGreaterThanOrEqual(2);
  });
});

describe('archive schedule panel', () => {
  const show = (
    current: ArchiveSchedule,
    input: Partial<Parameters<typeof renderArchiveSchedule>[2]> = {},
  ) => {
    const panel = renderArchiveSchedule(t, current, {
      requested: false,
      changed: { enabled: false, interval: false },
      backupActive: false,
      ...input,
    });
    expectArchivePanel(panel);
    return { panel, text: panelText(panel) };
  };

  it('has no note unless the operator asked for a change', () => {
    expect(show(schedule()).text).not.toContain(label('schedule_note', { note: '' }).trim());
  });

  it.each([
    ['changed nothing', { enabled: false, interval: false }, true, 'schedule_note_unchanged'],
    [
      'switched the schedule off',
      { enabled: true, interval: false },
      false,
      'schedule_note_disabled',
    ],
    ['switched it on', { enabled: true, interval: false }, true, 'schedule_note_changed'],
    ['changed the interval', { enabled: false, interval: true }, true, 'schedule_note_changed'],
  ] as const)('explains a request that %s', (_name, changed, enabled, note) => {
    const { text } = show(schedule({ enabled, nextRunAt: enabled ? NOW : null }), {
      requested: true,
      changed,
    });
    expect(text).toContain(t.t(`replies:archive.${note}`));
  });

  it('marks the settings the command altered and shows when the next run is', () => {
    const marker = label('schedule_changed_marker');
    const changed = show(schedule(), {
      requested: true,
      changed: { enabled: true, interval: true },
    });
    expect(changed.text.split(marker).length - 1).toBe(2);
    const quiet = show(schedule());
    expect(quiet.text).not.toContain(marker);
    expect(quiet.text).toContain(`<t:${String((NOW + 60_000) / 1000)}:f>`);
  });

  it('says the next run comes after the running pass, or that there is none', () => {
    expect(show(schedule({ running: true })).text).toContain(label('schedule_next_after_pass'));
    const off = show(schedule({ enabled: false, nextRunAt: null }));
    expect(off.text).toContain(label('value_none'));
    expect(show(schedule({ nextRunAt: null })).text).toContain(label('value_none'));
  });

  it('colours by state, marks a running pass and notes a paused schedule during a backup', () => {
    const running = show(schedule({ running: true }), { backupActive: true });
    expect(running.text).toContain('🔵');
    expect(running.text).toContain(label('periodic_paused'));
    const idle = show(schedule());
    expect(idle.text).toContain('🟢');
    expect(panelColor(idle.panel)).not.toBe(panelColor(show(schedule({ enabled: false })).panel));
    expect(show(schedule({ enabled: false })).text).toContain('⚪');
  });
});
