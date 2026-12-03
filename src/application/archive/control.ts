import type { ArchiveSchedule, ArchiveScheduleChange } from '../../core/archive/schedule';
import type { ArchiveCoverage, ArchiveFullBackupJob, ArchiveJob } from '../../core/archive/types';
import type { GuildId } from '../../core/ids';
import type { GuildConnection } from '../../persistence/connection';
import type { ArchivePanelRef } from '../../persistence/repositories/archive-control.repo';
import type { ArchiveReposFactory } from '../../persistence/repositories/archive-repos';
import { ArchiveConfirmationService, type ArchivePanelActor } from './control-confirmation';
import { ArchiveJobCommands } from './control-jobs';
import { ArchiveScheduleSettings } from './control-schedule';
import { archiveSnowflake, type ArchiveControlStores, type ControlResult } from './control-shared';
import { ArchiveStatusQueries, type ArchiveGapPage, type ArchiveStatus } from './control-status';

export type { ArchivePanelActor } from './control-confirmation';
export type { ArchiveControlStores } from './control-shared';
export type { ArchiveStatus } from './control-status';

/**
 * Discord control of one guild's archive, as the `/archive` command and panel
 * buttons see it. Expected rejections (a stale, foreign or expired request, a
 * conflicting backup) are returned as `ArchiveControlError`; invalid arguments
 * throw `ZodError`, and database faults propagate.
 */
export interface ArchiveControl {
  readSchedule(): Promise<ArchiveSchedule>;
  /** Changes only the given settings; unchanged settings keep the next run time. */
  updateSchedule(change: ArchiveScheduleChange): Promise<ArchiveSchedule>;
  /** The newest full backup in any state. */
  latestFullBackup(): Promise<ArchiveFullBackupJob | undefined>;
  job(jobId: string): ControlResult<ArchiveFullBackupJob>;
  /** Persists a single-use start approval bound to the operator, channel and panel. */
  requestConfirmation(actor: ArchivePanelActor): Promise<{ token: string; expiresAt: number }>;
  /** Consumes the approval and creates the full backup; a replay returns the same job. */
  confirm(token: string, actor: ArchivePanelActor): ControlResult<ArchiveFullBackupJob>;
  cancelConfirmation(token: string, actor: ArchivePanelActor): ControlResult<void>;
  /** Requests a cooperative stop. */
  stop(jobId: string): ControlResult<ArchiveFullBackupJob>;
  /** Queues the newest stopped or failed backup again; `panel` follows it. */
  resume(jobId: string, panel: ArchivePanelRef): ControlResult<ArchiveFullBackupJob>;
  /** Detaches the newest stopped or failed backup from `panel` before starting over. */
  prepareRestart(jobId: string, panel: ArchivePanelRef): ControlResult<void>;
  /** Moves the panel that follows a full backup, or switches its page. */
  setPanel(jobId: string, panel: ArchivePanelRef & { view: 'progress' | 'gaps' }): Promise<void>;
  /** Detaches a finished backup from a panel that now shows something else. */
  releasePanel(jobId: string, messageId: string): Promise<void>;
  /** Retained full-backup and periodic records, newest first. */
  recentRecords(): Promise<ArchiveJob[]>;
  /** Stored sources the bot cannot back up, grouped by reason then name. */
  gapChannels(page: number): Promise<ArchiveGapPage>;
  coverage(): Promise<ArchiveCoverage>;
  /** Bytes of `messages` and `archive_*` data and indexes in this guild's database. */
  archiveBytes(): Promise<number | undefined>;
  /** Live events abandoned after repeated reconciliation failures. */
  deadLetterCount(): Promise<number>;
  status(): Promise<ArchiveStatus>;
}

/**
 * One guild's archive control, composed from the job commands, start
 * confirmations, schedule settings and status queries so handlers depend on
 * the single {@link ArchiveControl} port. Discord control enqueues
 * full-backup work and reads archive status; the archive owner performs
 * every archive mutation.
 */
export const createArchiveControl = (
  stores: ArchiveControlStores,
  guildId: GuildId,
): ArchiveControl => {
  const guild = archiveSnowflake.parse(guildId);
  const jobs = new ArchiveJobCommands(stores.control, guild);
  const confirmations = new ArchiveConfirmationService(stores.control, guild);
  const queries = new ArchiveStatusQueries(stores);
  const schedule = new ArchiveScheduleSettings(stores.schedule);
  return {
    readSchedule: () => schedule.read(),
    updateSchedule: (change) => schedule.update(change),
    latestFullBackup: () => jobs.latestFullBackup(),
    job: (jobId) => jobs.job(jobId),
    requestConfirmation: (actor) => confirmations.requestConfirmation(actor),
    confirm: (token, actor) => confirmations.confirm(token, actor),
    cancelConfirmation: (token, actor) => confirmations.cancelConfirmation(token, actor),
    stop: (jobId) => jobs.stop(jobId),
    resume: (jobId, panel) => jobs.resume(jobId, panel),
    prepareRestart: (jobId, panel) => jobs.prepareRestart(jobId, panel),
    setPanel: (jobId, panel) => jobs.setPanel(jobId, panel),
    releasePanel: (jobId, messageId) => jobs.releasePanel(jobId, messageId),
    recentRecords: () => queries.recentRecords(),
    gapChannels: (page) => queries.gapChannels(page),
    coverage: () => queries.coverage(),
    archiveBytes: () => queries.archiveBytes(),
    deadLetterCount: () => queries.deadLetterCount(),
    status: () => queries.status(),
  };
};

/** What a composition root needs to build one guild's archive control. */
export interface ArchiveControlTarget {
  /** The guild database; it must be open. */
  readonly guild: GuildConnection;
  /** Interval of a schedule no operator has saved yet. */
  readonly defaultIntervalMs: number;
}

/** Builds archive control for one guild; registered as `TOKENS.ArchiveControlFactory`. */
export type ArchiveControlFactory = (target: ArchiveControlTarget) => ArchiveControl;

/**
 * The archive control factory over the given repositories; the msg-archive
 * composition root binds `archiveControlFactory(buildArchiveRepos)`.
 */
export const archiveControlFactory =
  (repos: ArchiveReposFactory): ArchiveControlFactory =>
  ({ guild, defaultIntervalMs }) => {
    const guildRepos = repos(guild);
    return createArchiveControl(
      { ...guildRepos, schedule: guildRepos.schedule(defaultIntervalMs) },
      guild.guildId,
    );
  };
