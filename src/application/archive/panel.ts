import {
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  escapeMarkdown,
  type APIMessageTopLevelComponent,
  type ButtonBuilder,
} from 'discord.js';
import {
  isResumableBackup,
  type ArchiveCoverage,
  type ArchiveFullBackupJob,
  type ArchiveGapChannel,
  type ArchiveJob,
  type ArchivePeriodicRecord,
} from '../../core/archive/types';
import type { ArchiveActivityStep, ArchiveProgressSnapshot } from '../../core/archive/progress';
import type {
  ArchiveInvalidRequestNotice,
  ArchivePeriodicSummary,
  ArchiveScheduleNotice,
} from '../../core/archive/schedule';
import { ARCHIVE_INVALID_REQUESTS } from '../../core/archive/limits';
import {
  actionButton,
  buttonRow,
  divider,
  joinWithinLimit,
  pageControls,
  sectionWithButton,
  textBlock,
  v2Edit,
  v2Message,
} from '../../infra/discord/v2';
import { archivePanelId, type ArchivePanelAction, type ArchivePanelOrigin } from './panel-ids';
import {
  ARCHIVE_COLORS,
  archiveChannelName,
  archiveCount,
  archiveDuration,
  archiveNumber,
  archiveReason,
  archiveTime,
  type ArchiveMark,
  type ArchiveText,
} from './panel-format';
import { statusMark } from '../../infra/discord/status-marks';

/** A public panel message: one Components V2 container. */
export interface ArchivePanel {
  readonly components: ContainerBuilder[];
}
interface PanelButton {
  readonly action: ArchivePanelAction;
  readonly label: string;
  readonly style?: ButtonStyle.Primary | ButtonStyle.Secondary | ButtonStyle.Danger;
}

const panelButton = (button: PanelButton): ButtonBuilder =>
  actionButton(archivePanelId(button.action), button.label, button.style);

/** `text` with `button` beside it when there is one, otherwise plain text. */
export const archiveRow = (
  container: ContainerBuilder,
  text: string,
  button?: PanelButton,
): ContainerBuilder =>
  button === undefined
    ? container.addTextDisplayComponents(textBlock(text))
    : container.addSectionComponents(sectionWithButton(text, panelButton(button)));

/** A container in `color` that opens with `heading`. */
export const archiveContainer = (color: number, heading: string): ContainerBuilder =>
  new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(textBlock(`## ${heading}`));

const addButtonRow = (container: ContainerBuilder, buttons: readonly PanelButton[]) =>
  container.addActionRowComponents(buttonRow(...buttons.map(panelButton)));

/** Display state of a full backup; `gaps` is complete with only known gaps left. */
export type ArchiveBackupState =
  'queued' | 'running' | 'stopping' | 'complete' | 'gaps' | 'stopped' | 'failed';

const hasGaps = (job: ArchiveJob): boolean => (job.result?.gaps?.length ?? 0) > 0;

export const archiveBackupState = (job: ArchiveFullBackupJob): ArchiveBackupState => {
  switch (job.status) {
    case 'queued':
      return 'queued';
    case 'running':
      return job.cancelRequested ? 'stopping' : 'running';
    case 'complete':
      return hasGaps(job) ? 'gaps' : 'complete';
    case 'cancelled':
      return 'stopped';
    case 'partial':
    case 'failed':
      return 'failed';
    default: {
      const unreachable: never = job.status;
      throw new TypeError(`Unknown archive job status ${String(unreachable)}`);
    }
  }
};
const STATE_COLORS: Readonly<Record<ArchiveBackupState, number>> = {
  queued: ARCHIVE_COLORS.running,
  running: ARCHIVE_COLORS.running,
  stopping: ARCHIVE_COLORS.running,
  complete: ARCHIVE_COLORS.complete,
  gaps: ARCHIVE_COLORS.gaps,
  stopped: ARCHIVE_COLORS.stopped,
  failed: ARCHIVE_COLORS.failed,
};
/** The status mark beside a full backup's state. */
export const BACKUP_STATE_MARKS: Readonly<Record<ArchiveBackupState, ArchiveMark>> = {
  queued: 'running',
  running: 'running',
  stopping: 'running',
  complete: 'ok',
  gaps: 'warning',
  stopped: 'off',
  failed: 'failed',
};
const STEP_KEYS: Readonly<Record<ArchiveActivityStep, string>> = {
  fetching: 'replies:archive.step_fetching',
  processing: 'replies:archive.step_processing',
  writing: 'replies:archive.step_writing',
  reactions: 'replies:archive.step_reactions',
  checkpoint: 'replies:archive.step_checkpoint',
  waiting: 'replies:archive.step_waiting',
  queued: 'replies:archive.step_queued',
  draining: 'replies:archive.step_draining',
};

const activityLine = (t: ArchiveText, snapshot: ArchiveProgressSnapshot): string | undefined => {
  const [first] = snapshot.activities;
  if (first === undefined) return undefined;
  const sources = snapshot.activities
    .map((activity) =>
      t.t('replies:archive.activity_source', {
        channel: archiveChannelName(t, activity.name),
        // Full scans fetch 100 messages per page.
        page: archiveNumber(Math.floor(activity.scanned / 100) + 1),
      }),
    )
    .join(t.t('replies:archive.list_separator'));
  return t.t('replies:archive.backup_activity', {
    sources: snapshot.activityCount > snapshot.activities.length ? `${sources}…` : sources,
    step: t.t(STEP_KEYS[first.step]),
  });
};

/** Speed over the recent window, in messages per second. */
const recentRate = (snapshot: ArchiveProgressSnapshot): number | undefined => {
  const recent = snapshot.recentThroughput;
  return recent === undefined || recent.windowMs < 1000
    ? undefined
    : recent.messages / (recent.windowMs / 1000);
};

/** Progress lines of the full-backup panel. */
const archiveBackupLines = (
  t: ArchiveText,
  job: ArchiveFullBackupJob,
  snapshot: ArchiveProgressSnapshot,
  now: number,
): string[] => {
  const state = archiveBackupState(job);
  const active = state === 'running' || state === 'stopping';
  const messages = snapshot.messages;
  const rate = active ? recentRate(snapshot) : undefined;
  const unknown = t.t('replies:archive.value_unknown');
  const lines = [
    ...(active ? [activityLine(t, snapshot)] : []),
    t.t('replies:archive.backup_channels_done', {
      completed: archiveNumber(snapshot.sources.completed),
      total: snapshot.sources.total > 0 ? archiveNumber(snapshot.sources.total) : unknown,
    }),
    t.t('replies:archive.backup_messages', {
      scanned: archiveNumber(messages.scanned),
      written: archiveNumber(messages.inserted + messages.updated),
      unchanged: archiveNumber(messages.unchanged),
    }),
    t.t('replies:archive.backup_reactions', {
      completed: archiveCount(t, 'count_messages', snapshot.reactions.completed),
      stale: archiveNumber(snapshot.reactions.stale ?? 0),
    }),
    ...(rate === undefined
      ? []
      : [t.t('replies:archive.backup_speed', { rate: archiveNumber(rate) })]),
    t.t('replies:archive.backup_timing', {
      cutoff: Number.isSafeInteger(job.options.cutoff) ? archiveTime(job.options.cutoff) : unknown,
      // Wall time since the job first started, so a restart mid-backup does not reset it.
      elapsed: archiveDuration(
        t,
        Math.max(0, (job.finishedAt ?? now) - (job.startedAt ?? job.createdAt)),
      ),
      updated: archiveTime(job.finishedAt ?? now, 'T'),
    }),
    ...(state === 'failed'
      ? [
          t.t('replies:archive.backup_failure', {
            reason: archiveReason(t, job.result?.reason ?? snapshot.reason),
          }),
        ]
      : []),
  ];
  return lines.filter((line): line is string => line !== undefined);
};

/**
 * Upper bound of one text block. Channel names are operator input, so a long
 * activity or gap list degrades to whole lines plus "…" instead of exceeding the
 * message's 4000-character V2 limit.
 */
const BLOCK_TEXT_LIMIT = 3000;
const boundedLines = (lines: readonly string[]): string =>
  joinWithinLimit(lines, { maxLength: BLOCK_TEXT_LIMIT, more: () => '…' });

/**
 * The panel that follows a full backup: a status mark in the heading, the progress
 * with **Stop** or **Resume** beside it, and the gap count with **Gap details**.
 * **Resume** appears when it is stopped or failed and still the newest one, and
 * **Start over** when the operator opened it with `/archive backup`.
 */
export const renderArchiveBackupPanel = (
  t: ArchiveText,
  job: ArchiveFullBackupJob,
  snapshot: ArchiveProgressSnapshot,
  options: { readonly now: number; readonly latest: boolean; readonly offerRestart?: boolean },
): ArchivePanel => {
  const state = archiveBackupState(job);
  const resumable = options.latest && isResumableBackup(job);
  const progressAction: PanelButton | undefined =
    state === 'queued' || state === 'running'
      ? {
          action: { kind: 'stop', jobId: job.jobId },
          label: t.t('replies:archive.button_stop'),
          style: ButtonStyle.Danger,
        }
      : resumable
        ? {
            action: { kind: 'resume', jobId: job.jobId },
            label: t.t('replies:archive.button_resume'),
            style: ButtonStyle.Primary,
          }
        : undefined;
  const container = archiveContainer(
    STATE_COLORS[state],
    `${statusMark(BACKUP_STATE_MARKS[state])} ${t.t('replies:archive.backup_title', {
      state: t.t(`replies:archive.backup_state_${state}`),
    })}`,
  );
  archiveRow(
    container,
    boundedLines(archiveBackupLines(t, job, snapshot, options.now)),
    progressAction,
  );
  if (resumable && options.offerRestart === true)
    archiveRow(container, `-# ${t.t('replies:archive.confirm_restart_effect')}`, {
      action: { kind: 'restart', jobId: job.jobId },
      label: t.t('replies:archive.button_restart'),
    });
  container.addSeparatorComponents(divider());
  archiveRow(
    container,
    t.t('replies:archive.backup_gaps', {
      gaps: archiveCount(t, 'count_gaps', snapshot.gapCount),
    }),
    {
      action: { kind: 'gaps', origin: { kind: 'job', jobId: job.jobId }, page: 1 },
      label: t.t('replies:archive.button_gaps'),
    },
  );
  return { components: [container] };
};

/** Shown once, in place, before a full backup starts or starts over with a new cutoff. */
export const renderArchiveConfirmPanel = (
  t: ArchiveText,
  input: {
    readonly guildName: string;
    readonly coverage?: ArchiveCoverage;
    readonly restart: boolean;
    readonly token: string;
    readonly expiresAt: number;
    readonly userId: string;
  },
): ArchivePanel => {
  const gaps = input.coverage
    ? input.coverage.gaps.denied + input.coverage.gaps.deleted + input.coverage.gaps.unknown
    : 0;
  const container = archiveContainer(
    ARCHIVE_COLORS.running,
    t.t(input.restart ? 'replies:archive.confirm_restart_title' : 'replies:archive.confirm_title'),
  ).addTextDisplayComponents(
    textBlock(
      t.t('replies:archive.confirm_guild', { guild: escapeMarkdown(input.guildName) }),
      input.coverage === undefined || input.coverage.readable + gaps === 0
        ? t.t('replies:archive.confirm_scope_unknown')
        : t.t('replies:archive.confirm_scope', {
            readable: archiveCount(t, 'count_readable_channels', input.coverage.readable),
            gaps: archiveCount(t, 'count_gaps', gaps),
          }),
      ...(input.restart ? [t.t('replies:archive.confirm_restart_effect')] : []),
      t.t('replies:archive.confirm_effect'),
      `-# ${t.t('replies:archive.confirm_binding', {
        user: `<@${input.userId}>`,
        expires: archiveTime(input.expiresAt, 'R'),
      })}`,
    ),
  );
  addButtonRow(container, [
    {
      action: { kind: 'start', token: input.token },
      label: t.t('replies:archive.button_start'),
      style: ButtonStyle.Primary,
    },
    {
      action: { kind: 'abort', token: input.token },
      label: t.t('replies:archive.button_cancel'),
    },
  ]);
  return { components: [container] };
};

/** A confirmation that was cancelled, expired or replaced; no buttons remain. */
export const renderArchiveNotice = (t: ArchiveText, key: string): ArchivePanel => ({
  components: [
    new ContainerBuilder()
      .setAccentColor(ARCHIVE_COLORS.stopped)
      .addTextDisplayComponents(textBlock(t.t(key))),
  ],
});

const GAP_KEYS: Readonly<Record<ArchiveGapChannel['access'], string>> = {
  denied: 'replies:archive.gap_denied',
  deleted: 'replies:archive.gap_deleted',
  unknown: 'replies:archive.gap_unknown',
};

/** Sources the bot cannot back up, grouped by reason, ten per page, paged in place. */
export const renderArchiveGapPage = (
  t: ArchiveText,
  page: { rows: readonly ArchiveGapChannel[]; total: number; page: number; pages: number },
  origin: ArchivePanelOrigin,
): ArchivePanel => {
  const lines: string[] = [];
  let group: ArchiveGapChannel['access'] | undefined;
  for (const row of page.rows) {
    if (row.access !== group) {
      group = row.access;
      lines.push(`**${t.t(GAP_KEYS[row.access])}**`);
    }
    lines.push(`- ${archiveChannelName(t, row.name)}`);
  }
  const container = archiveContainer(
    ARCHIVE_COLORS.stopped,
    t.t('replies:archive.gaps_title', {
      page: page.page,
      pages: page.pages,
      total: archiveCount(t, 'count_channels', page.total),
    }),
  ).addTextDisplayComponents(
    textBlock(lines.length === 0 ? t.t('replies:archive.gaps_none') : boundedLines(lines)),
  );
  const back = panelButton({
    action:
      origin.kind === 'status' ? { kind: 'status' } : { kind: 'progress', jobId: origin.jobId },
    label: t.t('replies:archive.button_back'),
  });
  // Custom IDs carry one-based pages. The disabled counter gets page 0, which the
  // parser rejects, so every button of the row keeps a distinct ID.
  const controls = pageControls({
    page: page.page - 1,
    pageCount: page.pages,
    customId: (target) =>
      archivePanelId({ kind: 'gaps', origin, page: target < 0 ? 0 : target + 1 }),
    previousLabel: t.t('replies:archive.button_previous'),
    nextLabel: t.t('replies:archive.button_next'),
  });
  container.addActionRowComponents(controls?.addComponents(back) ?? buttonRow(back));
  return { components: [container] };
};

const periodicResultKey = (record: ArchivePeriodicRecord): string => {
  switch (record.status) {
    case 'complete':
      return hasGaps(record)
        ? 'replies:archive.record_periodic_gaps'
        : 'replies:archive.record_periodic_complete';
    case 'cancelled':
      return 'replies:archive.record_periodic_interrupted';
    case 'partial':
    case 'failed':
      return 'replies:archive.record_periodic_failed';
    default: {
      const unreachable: never = record.status;
      throw new TypeError(`Unknown periodic record status ${String(unreachable)}`);
    }
  }
};
const recordKind = (record: ArchiveJob): { kind: string; result: string } => {
  switch (record.command) {
    case 'full-backup':
      return {
        kind: 'replies:archive.record_kind_full_backup',
        result: `replies:archive.backup_state_${archiveBackupState(record)}`,
      };
    case 'periodic':
      return { kind: 'replies:archive.record_kind_periodic', result: periodicResultKey(record) };
    default: {
      const unreachable: never = record;
      throw new TypeError(`Unknown archive record ${JSON.stringify(unreachable)}`);
    }
  }
};

/** The retained full-backup and periodic records, with **Back** to the status panel. */
export const renderArchiveRecords = (
  t: ArchiveText,
  records: readonly ArchiveJob[],
  now: number,
): ArchivePanel => {
  const rows = records.map((record) => {
    const labels = recordKind(record);
    return `- ${t.t('replies:archive.record_row', {
      kind: t.t(labels.kind),
      result: t.t(labels.result),
      started: archiveTime(record.startedAt ?? record.createdAt),
      duration: archiveDuration(
        t,
        (record.finishedAt ?? now) - (record.startedAt ?? record.createdAt),
      ),
    })}`;
  });
  const container = archiveContainer(
    ARCHIVE_COLORS.stopped,
    t.t('replies:archive.records_title'),
  ).addTextDisplayComponents(
    textBlock(rows.length === 0 ? t.t('replies:archive.records_none') : boundedLines(rows)),
  );
  addButtonRow(container, [
    { action: { kind: 'status' }, label: t.t('replies:archive.button_back') },
  ]);
  return { components: [container] };
};

/** The debug-channel message for repeated periodic failures or their recovery. */
export const renderArchiveScheduleNotice = (
  t: ArchiveText,
  notice: ArchiveScheduleNotice,
  nextRunAt: number | null,
): ArchivePanel => ({
  components: [
    notice.kind === 'failing'
      ? archiveContainer(
          ARCHIVE_COLORS.failed,
          `${statusMark('failed')} ${t.t('replies:archive.notice_failing_title')}`,
        ).addTextDisplayComponents(
          textBlock(
            t.t('replies:archive.notice_failing_count', { failures: notice.failures }),
            t.t('replies:archive.notice_failing_reason', {
              reason: archiveReason(t, notice.reason),
            }),
            nextRunAt === null
              ? t.t('replies:archive.notice_no_retry')
              : t.t('replies:archive.notice_next_retry', { next: archiveTime(nextRunAt, 'R') }),
          ),
        )
      : archiveContainer(
          ARCHIVE_COLORS.complete,
          `${statusMark('ok')} ${t.t('replies:archive.notice_recovered_title')}`,
        ).addTextDisplayComponents(textBlock(t.t('replies:archive.notice_recovered_body'))),
  ],
});

const NOTICE_LINES: Readonly<
  Record<(ArchiveScheduleNotice | ArchiveInvalidRequestNotice)['kind'], string>
> = {
  failing: 'replies:archive.notice_failing_title',
  recovered: 'replies:archive.notice_recovered_title',
  'invalid-requests': 'replies:archive.notice_invalid_title',
  'invalid-requests-recovered': 'replies:archive.notice_invalid_recovered_title',
};

/**
 * The plain line that carries a notice's mentions; a mobile push shows only this
 * text, not the card that follows it.
 */
export const archiveNoticeLine = (
  t: ArchiveText,
  notice: ArchiveScheduleNotice | ArchiveInvalidRequestNotice,
  mentions: readonly string[],
): string => [...mentions.map((id) => `<@${id}>`), t.t(NOTICE_LINES[notice.kind])].join(' ');

const SUMMARY_TITLES: Readonly<Record<ArchivePeriodicSummary['status'], string>> = {
  running: 'replies:archive.summary_title_running',
  complete: 'replies:archive.summary_title_complete',
  partial: 'replies:archive.summary_title_partial',
  failed: 'replies:archive.summary_title_failed',
  cancelled: 'replies:archive.summary_title_cancelled',
};

const summaryRange = (t: ArchiveText, summary: ArchivePeriodicSummary): string => {
  const cutoff = archiveTime(summary.cutoff);
  if (summary.full) return t.t('replies:archive.summary_range_full', { cutoff });
  return summary.coverageFrom === undefined
    ? t.t('replies:archive.summary_range_until', { cutoff })
    : t.t('replies:archive.summary_range', { from: archiveTime(summary.coverageFrom), cutoff });
};

const summaryLook = (summary: ArchivePeriodicSummary): { color: number; mark: ArchiveMark } =>
  summary.status === 'running'
    ? { color: ARCHIVE_COLORS.running, mark: 'running' }
    : summary.status === 'cancelled'
      ? { color: ARCHIVE_COLORS.stopped, mark: 'off' }
      : summary.status === 'failed'
        ? { color: ARCHIVE_COLORS.failed, mark: 'failed' }
        : summary.status === 'partial' || summary.gapCount > 0
          ? { color: ARCHIVE_COLORS.gaps, mark: 'warning' }
          : { color: ARCHIVE_COLORS.complete, mark: 'ok' };

/** Body lines of one periodic pass's summary. */
const periodicSummaryLines = (
  t: ArchiveText,
  summary: ArchivePeriodicSummary,
  nextRunAt: number | null,
): string[] => {
  const running = summary.status === 'running';
  const progress = summary.progress;
  const counts =
    summary.channels === undefined || summary.scanned === undefined || summary.written === undefined
      ? undefined
      : t.t('replies:archive.summary_counts', {
          channels: archiveNumber(summary.channels),
          scanned: archiveNumber(summary.scanned),
          written: archiveNumber(summary.written),
        });
  const lines = [
    summaryRange(t, summary),
    ...(running && progress !== undefined
      ? [
          t.t('replies:archive.summary_phase', {
            phase: t.t(`replies:archive.phase_${progress.phase}`),
          }),
          activityLine(t, progress),
          t.t('replies:archive.backup_channels', {
            completed: archiveNumber(progress.sources.completed),
            total:
              progress.sources.total > 0
                ? archiveNumber(progress.sources.total)
                : t.t('replies:archive.value_unknown'),
            gaps: archiveCount(t, 'count_gaps', progress.gapCount),
          }),
          t.t('replies:archive.backup_messages', {
            scanned: archiveNumber(progress.messages.scanned),
            written: archiveNumber(progress.messages.inserted + progress.messages.updated),
            unchanged: archiveNumber(progress.messages.unchanged),
          }),
        ]
      : []),
    counts,
    summary.gapCount > 0
      ? t.t('replies:archive.summary_gaps', { count: archiveNumber(summary.gapCount) })
      : undefined,
    summary.status === 'partial' || summary.status === 'failed'
      ? t.t('replies:archive.summary_reason', { reason: archiveReason(t, summary.reason) })
      : undefined,
    t.t(running ? 'replies:archive.summary_progress_timing' : 'replies:archive.summary_timing', {
      duration: archiveDuration(t, summary.finishedAt - summary.startedAt),
      updated: archiveTime(summary.finishedAt, 'T'),
      next:
        nextRunAt === null
          ? t.t('replies:archive.summary_next_disabled')
          : archiveTime(nextRunAt, 'R'),
    }),
  ];
  return lines.filter((line): line is string => line !== undefined);
};

/** One periodic pass's progress and result in the debug channel. */
export const renderArchivePeriodicSummary = (
  t: ArchiveText,
  summary: ArchivePeriodicSummary,
  nextRunAt: number | null,
): ArchivePanel => {
  const look = summaryLook(summary);
  return {
    components: [
      archiveContainer(
        look.color,
        `${statusMark(look.mark)} ${t.t(SUMMARY_TITLES[summary.status])}`,
      ).addTextDisplayComponents(
        textBlock(boundedLines(periodicSummaryLines(t, summary, nextRunAt))),
      ),
    ],
  };
};

/** The debug-channel notice of a high, or recovered, Discord invalid-request count. */
export const renderArchiveInvalidRequestNotice = (
  t: ArchiveText,
  notice: ArchiveInvalidRequestNotice,
): ArchivePanel => ({
  components: [
    notice.kind === 'invalid-requests'
      ? archiveContainer(
          ARCHIVE_COLORS.failed,
          `${statusMark('failed')} ${t.t('replies:archive.notice_invalid_title')}`,
        ).addTextDisplayComponents(
          textBlock(
            t.t('replies:archive.notice_invalid_count', {
              count: archiveNumber(notice.count),
              limit: archiveNumber(ARCHIVE_INVALID_REQUESTS.banLimit),
            }),
            t.t('replies:archive.notice_invalid_body', {
              limit: archiveNumber(ARCHIVE_INVALID_REQUESTS.banLimit),
              recovery: archiveNumber(ARCHIVE_INVALID_REQUESTS.recovery),
            }),
          ),
        )
      : archiveContainer(
          ARCHIVE_COLORS.complete,
          `${statusMark('ok')} ${t.t('replies:archive.notice_invalid_recovered_title')}`,
        ).addTextDisplayComponents(
          textBlock(
            t.t('replies:archive.notice_invalid_recovered_body', {
              recovery: archiveNumber(ARCHIVE_INVALID_REQUESTS.recovery),
            }),
          ),
        ),
  ],
});

/** The `editReply`/`update` body that shows `panel`; it converts a legacy embed panel. */
export const archivePanelEdit = (panel: ArchivePanel): ReturnType<typeof v2Edit> =>
  v2Edit(panel.components);

/** A new message that shows `panel`; nothing in it pings. */
export const archivePanelMessage = (panel: ArchivePanel): ReturnType<typeof v2Message> =>
  v2Message(panel.components);

/** The REST message edit body for `panel`, for edits outside an interaction. */
export const archivePanelRestEdit = (
  panel: ArchivePanel,
): {
  content: '';
  embeds: [];
  components: APIMessageTopLevelComponent[];
  flags: MessageFlags.IsComponentsV2;
  allowed_mentions: { parse: [] };
} => ({
  content: '',
  embeds: [],
  components: panel.components.map((component) => component.toJSON()),
  flags: MessageFlags.IsComponentsV2,
  allowed_mentions: { parse: [] },
});
