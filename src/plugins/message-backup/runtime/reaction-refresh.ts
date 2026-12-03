import { randomUUID } from 'node:crypto';
import { Routes } from 'discord.js';
import type { ArchiveSnapshot } from '../../../core/archive/types';
import { KnownPhaseEstimator, type RemainingEstimate } from '../flow/progress';
import type { SourceObservation, SourceObservations } from './observations';
import {
  expectedMembers,
  reactionKinds,
  reactionStreams,
  targetedReactions,
} from './reaction-plan';
import { ALL_REACTIONS, noReactions, type ReactionRefreshOptions } from './reaction-scope';
import { ReactionChunkStager } from './reaction-stager';
import {
  mutateArchive,
  type ArchiveGuildState,
  type ArchiveWorkerContextFor,
} from './worker-context';

/** Source evidence a refresh judges the message's reactions by. */
interface ReactionEvidence {
  readonly raw: Record<string, unknown>;
  readonly observation: SourceObservation | undefined;
}

/**
 * Rereads reaction membership lists and publishes them as new generations. A
 * refresh reads the source evidence, plans the lists to reread from it, stages
 * their pages and publishes them in one finalizing write while the evidence is
 * still current.
 */
export class ReactionRefresher {
  public constructor(
    private readonly ctx: ArchiveWorkerContextFor<'client' | 'config'>,
    private readonly observations: SourceObservations,
  ) {}

  public async refresh(
    state: ArchiveGuildState,
    raw: Record<string, unknown>,
    snapshot: ArchiveSnapshot,
    signal = state.signal.signal,
    onReactionProgress?: (estimate: RemainingEstimate | undefined) => Promise<void>,
    checkpoint?: () => Promise<void>,
    options: ReactionRefreshOptions = {},
  ): Promise<void> {
    const { fetchReactionMemberships, ArchiveReactionRefreshError } =
      await import('../flow/reactions');
    const scope = options.scope ?? ALL_REACTIONS;
    const generation = randomUUID();
    const active = state.reactions.generations.get(snapshot._id) ?? new Set<string>();
    active.add(generation);
    state.reactions.generations.set(snapshot._id, active);
    let ownPin: (() => void) | undefined;
    let refreshedRaw: Record<string, unknown> | undefined;
    try {
      const empty =
        scope.kind === 'all' ? this.freshEmptyEvidence(state, raw, snapshot) : undefined;
      if (empty !== undefined) {
        await this.publishEmpty(state, snapshot, generation, empty, signal, checkpoint);
        return;
      }
      if (options.staleMarked !== true)
        await mutateArchive(state, () =>
          state.repos.reactions.markReactionsStale(snapshot._id, Date.now()),
        );
      const evidence = await this.readEvidence(state, raw, snapshot, signal, (read) => {
        refreshedRaw = read;
      });
      const { observation } = evidence;
      if (observation?.valid === false) throw new Error('Reaction source changed during fetch');
      // Evidence without a read window is judged from now on, pinned for this refresh.
      if (observation === undefined) ownPin = state.dirty.pin(snapshot._id);
      const since = observation?.since ?? state.dirty.current;
      const gapVersion = observation?.gapVersion ?? state.continuity.gapVersion;
      const current = (): boolean =>
        this.observations.unchanged(state, snapshot._id, since, gapVersion);
      const { reactions, removedKeys } = targetedReactions(evidence.raw, scope);
      const stored =
        scope.kind === 'some' && scope.type !== undefined
          ? await state.repos.messages.findMessage(snapshot._id)
          : undefined;
      const estimator = new KnownPhaseEstimator(
        'reactions',
        expectedMembers(reactions),
        Date.now,
        state.reactions.rates,
      );
      await onReactionProgress?.(estimator.snapshot());
      const { streams, keyOf } = reactionStreams(
        reactions,
        reactionKinds(scope, stored),
        () => observation?.valid === true && current(),
      );
      const stager = new ReactionChunkStager({
        state,
        messageId: snapshot._id,
        channelId: snapshot.channelId,
        generation,
        keyOf,
        ...(options.onActivity === undefined ? {} : { onActivity: options.onActivity }),
      });
      if (streams.length > 0) stager.reportActivity();
      // Every list reflects all changes before its first read; later ones are dirty.
      const refreshedAt = Date.now();
      const result = await fetchReactionMemberships({
        rest: this.ctx.options.client.rest,
        channelId: snapshot.channelId,
        messageId: snapshot._id,
        streams,
        // `@discordjs/rest` runs every reaction read of a channel on one handler, one
        // after another, so a second stream only overlaps staging with the next read;
        // more streams would add no parallel requests.
        concurrency: Math.min(2, this.ctx.options.config.concurrency),
        pipelineBudget: this.ctx.pipelineBudget,
        signal,
        isCurrent: current,
        evidenceScope: String(since),
        request: async (key, operation) => {
          await checkpoint?.();
          return this.ctx.scheduler.run(
            key,
            'enrichment',
            () => {
              stager.reportActivity();
              return operation();
            },
            {
              signal,
              guildId: String(state.conn.guildId),
              resource: { route: 'reactions', channelId: snapshot.channelId },
            },
          );
        },
        stage: async (page) => {
          await checkpoint?.();
          if (signal.aborted) throw new Error('Archive reaction refresh cancelled');
          await stager.stage(page);
          estimator.commit(page.userIds.length);
          await onReactionProgress?.(estimator.snapshot());
        },
      });
      state.reactions.rates = estimator.speedSamples();
      if (signal.aborted) throw new Error('Archive reaction refresh cancelled');
      if (result.some((stream) => !stream.complete) || !current()) {
        throw new ArchiveReactionRefreshError(
          'Reaction membership changed or remains incomplete',
          result,
        );
      }
      await checkpoint?.();
      await stager.flush();
      await mutateArchive(state, async () => {
        if (!current()) throw new Error('Reaction membership invalidated before publication');
        await state.repos.reactions.finalizeReactionRefresh(
          snapshot._id,
          generation,
          stager.published(result),
          refreshedAt,
          scope.kind === 'some'
            ? { partial: { removedKeys, staleMark: scope.staleMark } }
            : undefined,
        );
      });
    } finally {
      ownPin?.();
      if (refreshedRaw !== undefined) this.observations.release(refreshedRaw);
      try {
        await onReactionProgress?.(undefined);
      } finally {
        active.delete(generation);
        if (active.size === 0) state.reactions.generations.delete(snapshot._id);
      }
    }
  }

  /** The observation proving `raw` has no reactions, while that proof is still current. */
  private freshEmptyEvidence(
    state: ArchiveGuildState,
    raw: Record<string, unknown>,
    snapshot: ArchiveSnapshot,
  ): SourceObservation | undefined {
    const observation = this.observations.get(raw);
    return observation?.valid === true &&
      noReactions(raw) &&
      this.observations.unchanged(state, snapshot._id, observation.since, observation.gapVersion)
      ? observation
      : undefined;
  }

  /** Fresh empty evidence needs one atomic publication, including removal of old references. */
  private async publishEmpty(
    state: ArchiveGuildState,
    snapshot: ArchiveSnapshot,
    generation: string,
    observation: SourceObservation,
    signal: AbortSignal,
    checkpoint: (() => Promise<void>) | undefined,
  ): Promise<void> {
    await checkpoint?.();
    await mutateArchive(state, async () => {
      if (signal.aborted) throw new Error('Archive reaction refresh cancelled');
      if (
        !this.observations.unchanged(state, snapshot._id, observation.since, observation.gapVersion)
      )
        throw new Error('Reaction membership invalidated before publication');
      await state.repos.reactions.finalizeReactionRefresh(snapshot._id, generation, [], Date.now());
    });
  }

  /**
   * The evidence to refresh from. A message read without a window and reporting no
   * reactions is read again, so its empty list is proven or its reactions are seen;
   * `onRead` receives that read before it is validated, for release.
   */
  private async readEvidence(
    state: ArchiveGuildState,
    raw: Record<string, unknown>,
    snapshot: ArchiveSnapshot,
    signal: AbortSignal,
    onRead: (read: Record<string, unknown>) => void,
  ): Promise<ReactionEvidence> {
    const observation = this.observations.get(raw);
    if (observation !== undefined || !noReactions(raw)) return { raw, observation };
    // The read window starts when the request runs, not while it waits in the queue.
    const refreshed = await this.ctx.scheduler.run(
      `reaction-evidence:${snapshot.channelId}:${snapshot._id}`,
      'enrichment',
      () =>
        this.observations.read(state, () =>
          this.ctx.options.client.rest.get(
            Routes.channelMessage(snapshot.channelId, snapshot._id),
            { signal },
          ),
        ),
      {
        signal,
        guildId: String(state.conn.guildId),
        resource: { route: 'message', channelId: snapshot.channelId },
      },
    );
    if (typeof refreshed === 'object' && refreshed !== null)
      onRead(refreshed as Record<string, unknown>);
    if (
      typeof refreshed !== 'object' ||
      refreshed === null ||
      !('id' in refreshed) ||
      ('reactions' in refreshed &&
        refreshed.reactions !== undefined &&
        !Array.isArray(refreshed.reactions))
    )
      throw new Error('Reaction source evidence unavailable');
    const read = refreshed as Record<string, unknown>;
    return { raw: read, observation: this.observations.get(read) };
  }

  public async sweepGarbage(state: ArchiveGuildState): Promise<void> {
    if ((state.reactions.nextGarbageAt ?? 0) > Date.now() || !state.ready) return;
    state.reactions.nextGarbageAt = Date.now() + 60_000;
    const olderThan = Date.now() - 86_400_000;
    const candidates = await state.repos.reactions.reactionGarbageCandidates(olderThan, 100);
    for (const messageId of candidates) {
      if (this.ctx.stopped) return;
      await mutateArchive(state, () =>
        state.repos.reactions.collectReactionGarbage(
          messageId,
          [...(state.reactions.generations.get(messageId) ?? [])],
          olderThan,
        ),
      );
      await state.repos.reactions.saveReactionGarbageCursor(messageId);
    }
    if (candidates.length === 0) await state.repos.reactions.saveReactionGarbageCursor(undefined);
  }
}
