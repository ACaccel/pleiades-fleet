import path from 'node:path';
import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { createDefaultTranslator, type Translator } from '../../../../src/core/i18n';
import { archiveJobProgress } from '../../../../src/core/archive/progress';
import type {
  ArchiveFullBackupJob,
  ArchivePeriodicRecord,
} from '../../../../src/core/archive/types';
import {
  archiveBackupState,
  renderArchiveBackupPanel,
  renderArchiveConfirmPanel,
  renderArchiveGapPage,
  renderArchiveInvalidRequestNotice,
  renderArchiveRecords,
  renderArchivePeriodicSummary,
  renderArchiveScheduleNotice,
  type ArchivePanel,
} from '../../../../src/application/archive/panel';
import { archivePanelId, parseArchivePanelId } from '../../../../src/application/archive/panel-ids';
import {
  renderArchiveSchedule,
  renderArchiveStatus,
} from '../../../../src/application/archive/panel-status';
import type { ArchiveStatus } from '../../../../src/application/archive/control';
import { ProgressTracker } from '../../../../src/plugins/message-backup/flow/progress';
import {
  expectArchivePanel,
  panelButtonIds,
  panelButtons,
  panelColor,
  panelHeading,
  panelText,
} from '../../../helpers/archive-panel';
import { ofType, texts, topLevel } from '../../../fixtures/discord/v2-card';

const translator = (locale: 'en' | 'zh-TW'): Promise<Translator> =>
  createDefaultTranslator({
    localesDir: path.resolve(__dirname, '../../../../src/i18n/locales'),
    fallbackLocale: locale,
  });
const JOB = '1:00000000-0000-4000-8000-000000000000';
const job = (overrides: Partial<ArchiveFullBackupJob> = {}): ArchiveFullBackupJob => ({
  jobId: JOB,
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
const periodic = (
  jobId: string,
  status: ArchivePeriodicRecord['status'],
  gaps: string[] = [],
): ArchivePeriodicRecord => ({
  jobId,
  requestId: jobId,
  guildId: '1',
  command: 'periodic',
  options: { cutoff: 1_700_000_000_000, full: false },
  status,
  result: { cutoff: 1_700_000_000_000, gaps, issueCount: 0 },
  cancelRequested: false,
  createdAt: 1_700_000_000_000,
  finishedAt: 1_700_000_001_000,
});
const buttons = panelButtonIds;
const text = panelText;
/**
 * Every rendered string comes from the catalog, with no raw key or placeholder,
 * and the panel is one container within the V2 limits that pings no one.
 */
const expectLocalized = (panel: ArchivePanel) => {
  expect(text(panel)).not.toMatch(/replies:|archive\.[a-z_]+|\{\{/);
  expectArchivePanel(panel);
};

describe('archive panel custom IDs', () => {
  it.each([
    { kind: 'start', token: 'A'.repeat(24) },
    { kind: 'abort', token: 'b'.repeat(24) },
    { kind: 'stop', jobId: JOB },
    { kind: 'resume', jobId: JOB },
    { kind: 'restart', jobId: JOB },
    { kind: 'progress', jobId: JOB },
    { kind: 'gaps', origin: { kind: 'status' }, page: 3 },
    { kind: 'gaps', origin: { kind: 'job', jobId: JOB }, page: 1 },
    { kind: 'status' },
    { kind: 'records' },
  ] as const)('round-trips $kind within the Discord length limit', (action) => {
    const id = archivePanelId(action);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseArchivePanelId(id)).toEqual(action);
  });

  it.each([
    'archive_panel|job',
    'archive|plans',
    'archive|start|short',
    'archive|gaps|status|0',
    'archive|status|extra',
    'archive|stop|bad id',
  ])('treats %s as stale', (id) => {
    expect(parseArchivePanelId(id)).toBeUndefined();
  });
});

describe('archive panels', () => {
  it.each(['en', 'zh-TW'] as const)('renders every full-backup state in %s', async (locale) => {
    const t = await translator(locale);
    const progress = new ProgressTracker({ cutoff: new Date(0), work: 'full-backup' });
    progress.activity('10', { step: 'writing', name: 'general', scanned: 120_000 });
    const states: [Partial<ArchiveFullBackupJob>, string][] = [
      [{ status: 'queued' }, 'queued'],
      [{ status: 'running' }, 'running'],
      [{ status: 'running', cancelRequested: true }, 'stopping'],
      [{ status: 'complete', result: { gaps: [] } }, 'complete'],
      [{ status: 'complete', result: { gaps: ['20: missing-view-channel'] } }, 'gaps'],
      [{ status: 'cancelled' }, 'stopped'],
      [{ status: 'partial', result: { reason: 'permission' } }, 'failed'],
      [{ status: 'failed', result: { reason: 'capacity' } }, 'failed'],
    ];
    for (const [overrides, state] of states) {
      const target = job(overrides);
      expect(archiveBackupState(target)).toBe(state);
      const panel = renderArchiveBackupPanel(t, target, progress.snapshot(), {
        now: Date.now(),
        latest: true,
      });
      expectLocalized(panel);
      expect(panelHeading(panel)).toContain(t.t(`replies:archive.backup_state_${state}`));
      // The gap summary always offers its details.
      expect(buttons(panel).at(-1)).toBe(`archive|gaps|${JOB}|1`);
    }
  });

  it('preserves distinct partial outcomes for full and periodic backups', async () => {
    const t = await translator('en');
    const target = job({ status: 'partial', result: { reason: 'permission' } });
    const full = renderArchiveBackupPanel(t, target, archiveJobProgress(target), {
      now: 1_700_000_060_000,
      latest: true,
    });
    expect(archiveBackupState(target)).toBe('failed');
    expect(panelColor(full)).toBe(0xed4245);
    expect(panelHeading(full)).toMatch(/^🔴 /);
    expect(text(full)).toContain(t.t('replies:archive.reason_permission'));
    expect(buttons(full)).toContain(`archive|resume|${JOB}`);

    const partial = renderArchivePeriodicSummary(
      t,
      {
        status: 'partial',
        full: false,
        cutoff: 1_700_000_000_000,
        startedAt: 1_699_999_880_000,
        finishedAt: 1_700_000_000_000,
        gapCount: 0,
        reason: 'permission',
      },
      null,
    );
    expect(panelColor(partial)).toBe(0xfee75c);
    expect(panelHeading(partial)).toBe(`🟡 ${t.t('replies:archive.summary_title_partial')}`);
  });

  it('labels the covered range and counts time since the job first started', async () => {
    const t = await translator('zh-TW');
    const progress = new ProgressTracker({ cutoff: new Date(0), work: 'full-backup' });
    // A restart re-claimed the job an hour ago, but it first started three hours ago.
    const started = 1_700_000_000_000;
    const panel = renderArchiveBackupPanel(
      t,
      job({ startedAt: started, resumedAt: started + 2 * 3_600_000 }),
      progress.snapshot(),
      { now: started + 3 * 3_600_000, latest: true },
    );
    const body = text(panel);
    expect(body).toContain('涵蓋範圍');
    expect(body).not.toContain('截止時間');
    expect(body).toContain('已執行 3 小時 0 分');
    expect(body).not.toContain('開始於');
  });

  it('shows the current page, stop control and failure reason', async () => {
    const t = await translator('en');
    const progress = new ProgressTracker({ cutoff: new Date(0), work: 'full-backup' });
    progress.activity('10', { step: 'writing', name: 'general', scanned: 119_950 });
    const running = renderArchiveBackupPanel(t, job(), progress.snapshot(), {
      now: Date.now(),
      latest: true,
    });
    expect(text(running)).toContain('#general page 1,200');
    expect(buttons(running)).toEqual([`archive|stop|${JOB}`, `archive|gaps|${JOB}|1`]);
    const failed = renderArchiveBackupPanel(
      t,
      job({ status: 'failed', result: { reason: 'capacity' } }),
      archiveJobProgress(job({ status: 'failed' })),
      { now: Date.now(), latest: true },
    );
    expect(text(failed)).toContain(t.t('replies:archive.reason_capacity'));
  });

  it('offers resume only on the newest unfinished backup and restart only when asked', async () => {
    const t = await translator('en');
    const stopped = job({ status: 'cancelled' });
    const progress = archiveJobProgress(stopped);
    expect(
      buttons(renderArchiveBackupPanel(t, stopped, progress, { now: 0, latest: true })),
    ).toEqual([`archive|resume|${JOB}`, `archive|gaps|${JOB}|1`]);
    expect(
      buttons(
        renderArchiveBackupPanel(t, stopped, progress, {
          now: 0,
          latest: true,
          offerRestart: true,
        }),
      ),
    ).toEqual([`archive|resume|${JOB}`, `archive|restart|${JOB}`, `archive|gaps|${JOB}|1`]);
    expect(
      buttons(renderArchiveBackupPanel(t, stopped, progress, { now: 0, latest: false })),
    ).toEqual([`archive|gaps|${JOB}|1`]);
    const complete = job({ status: 'complete', result: { gaps: [] } });
    expect(
      buttons(renderArchiveBackupPanel(t, complete, progress, { now: 0, latest: true })),
    ).toEqual([`archive|gaps|${JOB}|1`]);
  });

  it('keeps a page of the longest channel names inside the V2 limits', async () => {
    const t = await translator('zh-TW');
    const panel = renderArchiveGapPage(
      t,
      {
        rows: Array.from({ length: 10 }, (_, index) => ({
          channelId: String(index),
          name: `${'頻'.repeat(95)}${index}`,
          access: 'denied' as const,
        })),
        total: 100_000,
        page: 10_000,
        pages: 10_000,
      },
      { kind: 'status' },
    );
    expectLocalized(panel);
    expect(panelButtons(panel).map((button) => button.disabled ?? false)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('puts start over beside its explanation, between progress and gaps', async () => {
    const t = await translator('zh-TW');
    const stopped = job({ status: 'cancelled' });
    const panel = renderArchiveBackupPanel(t, stopped, archiveJobProgress(stopped), {
      now: 0,
      latest: true,
      offerRestart: true,
    });
    expectLocalized(panel);
    const sections = ofType(topLevel(panel), ComponentType.Section);
    expect(sections.map((section) => section.accessory?.label)).toEqual([
      t.t('replies:archive.button_resume'),
      t.t('replies:archive.button_restart'),
      t.t('replies:archive.button_gaps'),
    ]);
    expect(texts(sections[1]?.components ?? [])).toEqual([
      `-# ${t.t('replies:archive.confirm_restart_effect')}`,
    ]);
  });

  it.each(['en', 'zh-TW'] as const)(
    'renders confirmation, gaps, records and notices in %s',
    async (locale) => {
      const t = await translator(locale);
      const confirm = renderArchiveConfirmPanel(t, {
        guildName: 'Guild',
        coverage: { readable: 117, gaps: { denied: 2, deleted: 1, unknown: 0 } },
        restart: true,
        token: 'A'.repeat(24),
        expiresAt: 1_700_000_300_000,
        userId: '11',
      });
      expectLocalized(confirm);
      expect(buttons(confirm)).toEqual([
        `archive|start|${'A'.repeat(24)}`,
        `archive|abort|${'A'.repeat(24)}`,
      ]);
      const gaps = renderArchiveGapPage(
        t,
        {
          rows: [
            { channelId: '1', name: 'gone', access: 'deleted' },
            { channelId: '2', name: 'secret*', access: 'denied' },
            { channelId: '3', name: '', access: 'denied' },
          ],
          total: 13,
          page: 1,
          pages: 2,
        },
        { kind: 'status' },
      );
      expectLocalized(gaps);
      expect(text(gaps)).toContain('#secret\\*');
      expect(panelButtons(gaps).map((button) => button.disabled ?? false)).toEqual([
        true,
        true,
        false,
        false,
      ]);
      // In-place paging: every ID is distinct and Back returns to the origin.
      expect(buttons(gaps)).toEqual([
        'archive|gaps|status|1',
        'archive|gaps|status|0',
        'archive|gaps|status|2',
        'archive|status',
      ]);
      const single = renderArchiveGapPage(
        t,
        { rows: [], total: 0, page: 1, pages: 1 },
        { kind: 'job', jobId: JOB },
      );
      expectLocalized(single);
      expect(buttons(single)).toEqual([`archive|progress|${JOB}`]);
      expect(text(single)).toContain(t.t('replies:archive.gaps_none'));
      const records = renderArchiveRecords(
        t,
        [
          job({ status: 'complete', result: { gaps: ['x'] }, finishedAt: 1_700_000_100_000 }),
          periodic('1:p', 'cancelled'),
          periodic('1:q', 'partial'),
          periodic('1:r', 'complete', ['20: missing-view-channel']),
        ],
        1_700_000_200_000,
      );
      expectLocalized(records);
      for (const kind of ['failing', 'recovered'] as const) {
        const notice = renderArchiveScheduleNotice(
          t,
          { kind, failures: 3, reason: 'permission', createdAt: 1 },
          kind === 'failing' ? 1_700_000_000_000 : null,
        );
        expectLocalized(notice);
        expect(buttons(notice)).toEqual([]);
      }
      const invalid = renderArchiveInvalidRequestNotice(t, {
        kind: 'invalid-requests',
        count: 1234,
        createdAt: 1,
      });
      expectLocalized(invalid);
      expect(text(invalid)).toContain('1,234');
      expect(text(invalid)).toContain('10,000');
      const recovered = renderArchiveInvalidRequestNotice(t, {
        kind: 'invalid-requests-recovered',
        createdAt: 2,
      });
      expectLocalized(recovered);
      expect(text(recovered)).toContain('200');
    },
  );

  it.each(['en', 'zh-TW'] as const)('renders periodic pass summaries in %s', async (locale) => {
    const t = await translator(locale);
    const base = {
      full: false,
      cutoff: 1_700_000_000_000,
      startedAt: 1_699_999_880_000,
      finishedAt: 1_700_000_000_000,
      gapCount: 0,
    } as const;
    const progress = new ProgressTracker({
      cutoff: new Date(base.cutoff),
      startedAt: base.startedAt,
      work: 'periodic',
    });
    progress.setPhase('history');
    const running = renderArchivePeriodicSummary(
      t,
      { ...base, status: 'running', progress: progress.snapshot() },
      base.startedAt,
    );
    expectLocalized(running);
    expect(panelHeading(running)).toBe(`🔵 ${t.t('replies:archive.summary_title_running')}`);
    expect(panelColor(running)).toBe(0x5865f2);
    expect(text(running)).toContain(t.t('replies:archive.phase_history'));
    expect(text(running)).not.toContain('<t:1699999880:R>');
    const paused = renderArchivePeriodicSummary(t, { ...base, status: 'cancelled' }, null);
    expectLocalized(paused);
    expect(panelHeading(paused)).toBe(`⚪ ${t.t('replies:archive.summary_title_cancelled')}`);
    const complete = renderArchivePeriodicSummary(
      t,
      {
        ...base,
        status: 'complete',
        coverageFrom: 1_699_996_400_000,
        channels: 1092,
        scanned: 9733,
        written: 45,
      },
      1_700_003_600_000,
    );
    expectLocalized(complete);
    expect(buttons(complete)).toEqual([]);
    expect(panelColor(complete)).toBe(0x57f287);
    for (const part of [
      '<t:1699996400:f>',
      '<t:1700000000:f>',
      '<t:1700003600:R>',
      '1,092',
      '9,733',
    ])
      expect(text(complete)).toContain(part);

    const full = renderArchivePeriodicSummary(t, { ...base, status: 'complete', full: true }, null);
    expectLocalized(full);
    expect(text(full)).toContain(t.t('replies:archive.summary_next_disabled'));
    expect(text(full)).toContain(
      t.t('replies:archive.summary_range_full', { cutoff: '<t:1700000000:f>' }),
    );
    // Without counts the summary is only its range and timing lines.
    expect(text(full).split('\n')).toHaveLength(3);

    const until = renderArchivePeriodicSummary(
      t,
      { ...base, status: 'complete', gapCount: 3 },
      null,
    );
    expectLocalized(until);
    expect(panelColor(until)).toBe(0xfee75c);
    expect(text(until)).toContain(
      t.t('replies:archive.summary_range_until', { cutoff: '<t:1700000000:f>' }),
    );

    const partial = renderArchivePeriodicSummary(
      t,
      { ...base, status: 'partial', reason: 'permission', channels: 1, scanned: 2, written: 0 },
      1_700_000_060_000,
    );
    expectLocalized(partial);
    expect(panelColor(partial)).toBe(0xfee75c);
    expect(text(partial)).toContain(t.t('replies:archive.reason_permission'));

    const failed = renderArchivePeriodicSummary(
      t,
      { ...base, status: 'failed' },
      1_700_000_060_000,
    );
    expectLocalized(failed);
    expect(panelColor(failed)).toBe(0xed4245);
    expect(panelHeading(failed)).toBe(`🔴 ${t.t('replies:archive.summary_title_failed')}`);
  });

  it.each(['en', 'zh-TW'] as const)('renders status and schedule in %s', async (locale) => {
    const t = await translator(locale);
    const status: ArchiveStatus = {
      fullBackup: job({ status: 'running' }),
      schedule: {
        enabled: true,
        intervalMs: 86_400_000,
        nextRunAt: 1_700_000_100_000,
        running: false,
        revision: 1,
        pauseVersion: 0,
        lastCompletedAt: 1_700_000_000_000,
      },
      coverage: { readable: 117, gaps: { denied: 2, deleted: 1, unknown: 0 } },
      continuity: { continuousSince: 1_700_000_000_000 },
      inbox: { pending: 0, dead: 0 },
      host: { usedBytes: 42_100_000_000, budgetBytes: 100_000_000_000, measuredAt: 1 },
    };
    const panel = renderArchiveStatus(t, status, 1_600_000_000, 1_700_000_200_000);
    expectLocalized(panel);
    expect(text(panel)).toContain('1.6 GB');
    expect(text(panel)).toContain('42.1 / 100 GB');
    expect(text(panel)).toContain(t.t('replies:archive.periodic_paused'));
    // Each button sits beside what it opens: records by the backups, gaps by coverage.
    expect(buttons(panel)).toEqual(['archive|records', 'archive|gaps|status|1', 'archive|status']);
    expect(text(panel)).toContain('🔵 **');
    expect(text(panel)).toContain('🟡 **');
    expect(text(panel)).toContain('<t:1700000200:f>');
    const unknown = renderArchiveStatus(
      t,
      { ...status, fullBackup: undefined, host: undefined, continuity: undefined },
      undefined,
      1_700_000_200_000,
    );
    expectLocalized(unknown);
    expect(text(unknown)).not.toContain(t.t('replies:archive.periodic_paused'));
    const schedule = renderArchiveSchedule(t, status.schedule, {
      requested: true,
      changed: { enabled: true, interval: false },
      backupActive: false,
    });
    expectLocalized(schedule);
  });
});
