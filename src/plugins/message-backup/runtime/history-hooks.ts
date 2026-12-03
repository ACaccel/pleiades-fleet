import type { GuildBasedChannel } from 'discord.js';
import type { DiscoveryGap, DiscoveryLocation } from '../flow/discovery';
import type { ArchivePhase } from '../flow/progress';
import type { ArchivePipelineBudget, PipelineSnapshot } from '../flow/pipeline';
import type { ArchiveHistoryCheckpoint as HistoryCheckpoint } from '../../../core/archive/types';
import type { ArchiveSourceRetryPolicy } from './source-failure';

/** What one history source is doing, reported through `HistoryHooks.onActivity`. */
export interface HistoryActivity {
  readonly step: 'fetching' | 'processing' | 'writing' | 'reactions' | 'checkpoint';
  readonly scanned?: number;
  readonly pageProcessed?: number;
  readonly pageTotal?: number;
  readonly provisional?: boolean;
}

/** The step a source last reached, reported when it fails. */
export type HistorySourceStep = HistoryActivity['step'] | 'loading';

/** The scan pass's collaborators and the bounds of one history scan. */
export interface HistoryHooks {
  readonly runId: string;
  readonly cutoff: number;
  readonly full: boolean;
  /** Sources that need a full scan even when the run is incremental. */
  readonly fullChannelIds?: readonly string[];
  /** Incremental lower bounds never start after this time (see `ArchivePeriodicRun.rescanFrom`). */
  readonly rescanFrom?: number;
  readonly overlapMinutes: number;
  readonly concurrency: number;
  readonly signal: AbortSignal;
  readonly load: (
    channelId: string,
  ) => Promise<{ checkpoint?: HistoryCheckpoint; lastMessageId?: string }>;
  readonly checkpoint: (channel: GuildBasedChannel, checkpoint: HistoryCheckpoint) => Promise<void>;
  readonly consume: (
    raw: Record<string, unknown>,
    channel: GuildBasedChannel,
  ) => Promise<boolean | void>;
  readonly consumePage?: (
    raw: readonly Record<string, unknown>[],
    channel: GuildBasedChannel,
  ) => Promise<readonly (boolean | void)[]>;
  readonly pipelineBudget?: ArchivePipelineBudget;
  /** Developer comparisons may disable speculation without changing the durable consumer. */
  readonly prefetch?: boolean;
  /** In-sweep retries of transiently failing sources; tests shorten the waits. */
  readonly sourceRetry?: ArchiveSourceRetryPolicy;
  readonly onPipeline?: (snapshot: PipelineSnapshot) => void;
  readonly onActivity?: (channelId: string, activity: HistoryActivity | undefined) => void;
  readonly completed?: (channelId: string, checkpoint: HistoryCheckpoint) => void;
  readonly fetched?: (channelId: string, count: number) => void;
  readonly afterPage: () => Promise<void>;
  readonly request: <T>(
    key: string,
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  readonly knownChannelIds?: readonly string[];
  readonly inventory?: (
    locations: readonly DiscoveryLocation[],
    gaps: readonly DiscoveryGap[],
    readableChannelIds: readonly string[],
  ) => Promise<void>;
  readonly revalidated?: (
    channelId: string,
    access: 'readable' | 'denied' | 'unknown' | 'deleted',
    channel?: GuildBasedChannel,
    reason?: string,
  ) => Promise<void>;
  readonly failed?: (reason: string) => void;
  readonly phase?: (phase: ArchivePhase) => void;
  readonly discovered?: (channelIds: readonly string[]) => void;
  /**
   * Orders one sweep's pending sources before dispatch; without it they run in
   * discovery order. A rejection, or a result that is not a permutation of its
   * input, keeps discovery order.
   */
  readonly order?: (
    channels: readonly GuildBasedChannel[],
  ) => Promise<readonly GuildBasedChannel[]>;
  readonly progress: (
    channelId: string,
    delta: number,
    checkpoint: HistoryCheckpoint,
  ) => Promise<void>;
}

/** The outcome of one history scan. */
export interface HistoryResult {
  scanned: number;
  channels: number;
  /** Blocking failures: coverage may be recoverable by retrying the same cutoff. */
  issues: string[];
  /** Known coverage gaps (permissions, unsupported types) that retrying cannot close. */
  gaps: string[];
}
