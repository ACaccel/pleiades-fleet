import type { ArchiveMessage, ArchiveSnapshot } from '../../../core/archive/types';
import type { ArchiveProgressSnapshot } from '../../../core/archive/progress';
import { mergeSnapshot, reactionStreamKey } from '../../../core/archive/normalize';
import {
  applyPolicyDecision,
  evaluatePolicy,
  type ArchivePolicy,
  type ArchivePolicyLocation,
} from '../../../core/archive/policy';
import { ARCHIVE_LIMITS } from '../../../core/archive/limits';
import { ArchiveLimitExceededError } from '../../../core/archive/errors';
import type { ArchiveSnapshotContext } from '../../../persistence/repositories/archive.repo';
import { archiveDocumentBytes } from '../../../persistence/repositories/archive-mutation';
import type { SourceObservation, SourceObservations } from './observations';
import { noReactions, rawReactions, sameReactionCounts } from './reaction-scope';
import { mutateArchive, type ArchiveGuildState } from './worker-context';

/** One stored history page's write counts. */
export type PageWriteCounts = Pick<
  ArchiveProgressSnapshot['messages'],
  'inserted' | 'updated' | 'unchanged' | 'durable'
>;

/**
 * The next writer turn of a page from `offset`: the rest of the page within the
 * batch limits, stopping before a repeated identity, which must observe the
 * preceding durable commit. A single document larger than the byte limit forms a
 * turn of its own.
 */
export const nextSnapshotBatch = (
  snapshots: readonly ArchiveSnapshot[],
  offset: number,
): ArchiveSnapshot[] => {
  const batch: ArchiveSnapshot[] = [];
  const identities = new Set<string>();
  let batchBytes = 0;
  for (const snapshot of snapshots.slice(offset)) {
    if (identities.has(snapshot._id) || batch.length >= ARCHIVE_LIMITS.batchDocuments) break;
    const bytes = archiveDocumentBytes(snapshot);
    if (batch.length > 0 && batchBytes + bytes > ARCHIVE_LIMITS.batchBytes) break;
    identities.add(snapshot._id);
    batch.push(snapshot);
    batchBytes += bytes;
  }
  return batch;
};

/**
 * Whether a periodic pass may keep a message's published reaction lists instead of
 * rereading them. Gateway capture has been lossless since `continuousSince`
 * and every later reaction change reaches the inbox, so lists completely
 * refreshed after it stay current while the message has no unsettled live
 * change. The page must still report the same reactions and counts, read without
 * a change since, and every stream must be published and not marked stale.
 * Full scans and sources whose live events may be missing never reuse lists.
 */
export const reactionsCurrent = (
  observations: Pick<SourceObservations, 'unchanged'>,
  state: ArchiveGuildState,
  raw: Record<string, unknown>,
  stored: ArchiveMessage | null,
  observation: Pick<SourceObservation, 'since' | 'gapVersion' | 'valid'>,
): boolean => {
  if (
    stored === null ||
    stored.deletedAt !== undefined ||
    stored.reactionsStaleAt !== undefined ||
    stored.reactionsFreshAt === undefined ||
    stored.reactionsFreshAt < state.continuity.continuousSince ||
    state.dirty.versionOf(stored._id) !== undefined ||
    !observation.valid ||
    !observations.unchanged(state, stored._id, observation.since, observation.gapVersion)
  )
    return false;
  const reactions = rawReactions(raw);
  if (
    reactions.length === 0 ||
    reactions.some((reaction) => reaction.count_details === undefined) ||
    !sameReactionCounts(raw, stored)
  )
    return false;
  const streams = new Set<string>(
    reactions.flatMap((reaction) => [
      reactionStreamKey(reaction.key, 0),
      reactionStreamKey(reaction.key, 1),
    ]),
  );
  const published = Object.entries(stored.reactionGenerations ?? {});
  return (
    published.length === streams.size &&
    published.every(([key, entry]) => streams.has(key) && entry?.complete === true)
  );
};

/** One history page to store, and how. */
interface HistoryPage {
  readonly state: ArchiveGuildState;
  readonly raws: readonly Record<string, unknown>[];
  readonly channelId: string;
  readonly location: ArchivePolicyLocation;
  readonly signal: AbortSignal;
  /** A periodic pass may keep lists that Gateway capture proves current. */
  readonly reuseReactions: boolean;
}

/** An admitted snapshot ready for the batch write. */
interface PreparedWrite {
  readonly stored: ArchiveSnapshot;
  readonly context: ArchiveSnapshotContext;
}

const cancelledBeforeWrite = (): Error => new Error('Archive page cancelled before write');

/**
 * Stores the snapshots of one history page in writer turns and records, per
 * message, what its reaction lists need next: `emptyFinalized` lists were published
 * empty by the write itself, `reused` lists stay as published, and `staleMarked`
 * lists were marked stale by the write and are refreshed afterwards.
 */
export class HistoryPageWrite {
  public readonly admitted: boolean[] = [];
  public readonly counts: PageWriteCounts = { inserted: 0, updated: 0, unchanged: 0, durable: 0 };
  public readonly emptyFinalized = new Set<number>();
  public readonly staleMarked = new Set<number>();
  public readonly reused = new Set<number>();

  /** `snapshots` are the page's normalized messages; admitted ones are replaced by what is stored. */
  public constructor(
    private readonly policy: ArchivePolicy,
    private readonly observations: SourceObservations,
    private readonly page: HistoryPage,
    public readonly snapshots: ArchiveSnapshot[],
  ) {}

  /** Writes the page turn by turn, passing `checkpoint` before each turn. */
  public async run(checkpoint: () => Promise<void>): Promise<void> {
    for (let offset = 0; offset < this.snapshots.length;) {
      await checkpoint();
      const batch = nextSnapshotBatch(this.snapshots, offset);
      this.reportWriting();
      await mutateArchive(this.page.state, () => this.writeBatch(batch, offset));
      // A turn shrunk by large stored documents advances only by what it wrote.
      offset += batch.length;
    }
  }

  private reportWriting(): void {
    this.page.state.progress?.activity(this.page.channelId, {
      step: 'writing',
      pageProcessed: this.admitted.length,
      pageTotal: this.page.raws.length,
      provisional: true,
    });
  }

  private async writeBatch(batch: ArchiveSnapshot[], offset: number): Promise<void> {
    const { state, signal } = this.page;
    const previous = await this.loadPrevious(batch);
    const pending: ArchiveSnapshot[] = [];
    const contexts: ArchiveSnapshotContext[] = [];
    const positions: number[] = [];
    let reservationBytes = 0;
    for (const [batchIndex, snapshot] of batch.entries()) {
      if (signal.aborted) throw cancelledBeforeWrite();
      const observed =
        previous === undefined
          ? await state.repos.messages.findMessage(snapshot._id)
          : (previous.get(snapshot._id) ?? null);
      const index = offset + batchIndex;
      const prepared = await this.prepare(snapshot, observed, index);
      if (prepared === undefined) continue;
      pending.push(prepared.stored);
      contexts.push(prepared.context);
      positions.push(index);
      reservationBytes +=
        (archiveDocumentBytes(prepared.stored) +
          (observed === null ? 0 : archiveDocumentBytes(observed))) *
          4 +
        4096;
      this.admitted.push(observed?.deletedAt === undefined);
      this.reportWriting();
    }
    if (pending.length > 0) await this.persist(pending, contexts, positions, reservationBytes);
  }

  /**
   * The stored documents of a turn. Large stored documents shrink the turn in place;
   * a single one that is still too large is read on its own (`undefined`).
   */
  private async loadPrevious(
    batch: ArchiveSnapshot[],
  ): Promise<ReadonlyMap<string, ArchiveMessage> | undefined> {
    for (;;) {
      try {
        return await this.page.state.repos.messages.loadSnapshotBatch(
          batch.map((item) => item._id),
        );
      } catch (error) {
        if (!(error instanceof ArchiveLimitExceededError)) throw error;
        if (batch.length === 1) return undefined;
        batch.splice(Math.ceil(batch.length / 2));
      }
    }
  }

  /**
   * Applies the policy to one snapshot. A rejected one is discarded with any
   * unresolved stored copy and resolves to `undefined`; an admitted one gets the
   * write context its reaction lists need.
   */
  private async prepare(
    snapshot: ArchiveSnapshot,
    observed: ArchiveMessage | null,
    index: number,
  ): Promise<PreparedWrite | undefined> {
    const { state, location } = this.page;
    const decision = evaluatePolicy(mergeSnapshot(observed ?? {}, snapshot), this.policy, location);
    if (!decision.admitted) {
      if (observed !== null)
        await state.storage.withReservation(4096, true, () =>
          state.repos.messages.discardUnresolved(observed),
        );
      this.admitted.push(false);
      return undefined;
    }
    const stored = applyPolicyDecision(snapshot, decision);
    this.snapshots[index] = stored;
    const raw = this.page.raws[index]!;
    const observation = this.observations.get(raw);
    // An interaction record keeps no reactions, so it never publishes membership.
    const proof =
      decision.reason !== 'interaction-record' &&
      observed?.deletedAt === undefined &&
      observation?.valid === true &&
      noReactions(raw) &&
      this.observations.unchanged(state, snapshot._id, observation.since, observation.gapVersion)
        ? observation
        : undefined;
    // A nonempty refresh follows unless the published lists are proven current;
    // the snapshot write marks its lists stale.
    const refreshes =
      proof === undefined &&
      decision.reason !== 'interaction-record' &&
      observed?.deletedAt === undefined;
    if (
      refreshes &&
      this.page.reuseReactions &&
      observation !== undefined &&
      reactionsCurrent(this.observations, state, raw, observed, observation)
    )
      this.reused.add(index);
    else if (refreshes) this.staleMarked.add(index);
    const context: ArchiveSnapshotContext = {
      observed,
      ...(this.staleMarked.has(index) ? { staleReactions: snapshot.observedAt } : {}),
      ...(proof === undefined ? {} : { emptyReactions: this.emptyReactions(snapshot, proof) }),
    };
    return { stored, context };
  }

  /** Publishes empty lists with the write while the proof is still current. */
  private emptyReactions(
    snapshot: ArchiveSnapshot,
    proof: SourceObservation,
  ): NonNullable<ArchiveSnapshotContext['emptyReactions']> {
    const { state, signal } = this.page;
    return {
      observedAt: snapshot.observedAt,
      assertCurrent: () => {
        if (signal.aborted) throw cancelledBeforeWrite();
        if (!this.observations.unchanged(state, snapshot._id, proof.since, proof.gapVersion))
          throw new Error('Reaction membership invalidated before publication');
      },
    };
  }

  private async persist(
    pending: ArchiveSnapshot[],
    contexts: ArchiveSnapshotContext[],
    positions: readonly number[],
    reservationBytes: number,
  ): Promise<void> {
    const { state, signal } = this.page;
    const outcomes = await state.storage.withReservation(reservationBytes, true, () =>
      state.repos.messages.persistSnapshotsBatch(pending, {
        snapshotContexts: contexts,
        beforeWrite: () => {
          if (signal.aborted) throw cancelledBeforeWrite();
        },
      }),
    );
    for (const [index, outcome] of outcomes.entries()) {
      const position = positions[index]!;
      if (!this.admitted[position]) continue;
      this.counts.durable += 1;
      if (outcome === 'stale') this.counts.unchanged += 1;
      else if (outcome === 'filled') this.counts.updated += 1;
      else this.counts[outcome] += 1;
      // A stale or filled observation never publishes its empty reaction evidence.
      if (
        contexts[index]?.emptyReactions !== undefined &&
        outcome !== 'stale' &&
        outcome !== 'filled'
      )
        this.emptyFinalized.add(position);
    }
  }
}
