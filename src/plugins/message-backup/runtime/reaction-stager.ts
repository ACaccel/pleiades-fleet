import { reactionStreamKey } from '../../../core/archive/normalize';
import { ARCHIVE_LIMITS } from '../../../core/archive/limits';
import type {
  ArchiveReactionChunk,
  ArchiveReactionStream,
} from '../../../persistence/repositories/archive-reaction.repo';
import type { ReactionRefreshOptions } from './reaction-scope';
import { mutateArchive, type ArchiveGuildState } from './worker-context';

/** One page of a membership list, as `fetchReactionMemberships` stages it. */
interface StagedPage {
  readonly emoji: string;
  readonly kind: 'normal' | 'burst';
  readonly page: number;
  readonly userIds: string[];
}

interface ReactionChunkStagerOptions {
  readonly state: ArchiveGuildState;
  readonly messageId: string;
  readonly channelId: string;
  readonly generation: string;
  readonly keyOf: (emoji: string) => string;
  readonly onActivity?: ReactionRefreshOptions['onActivity'];
}

/**
 * Stages one refresh generation's membership pages and writes them in batches
 * bounded by the archive batch limits. It counts the chunks of each list for the
 * publication and the users and pages staged so far for activity reports.
 */
export class ReactionChunkStager {
  private staged: ArchiveReactionChunk[] = [];
  private stagedBytes = 0;
  private readonly chunks = new Map<string, number>();
  private reactionUsers = 0;
  private reactionPages = 0;

  public constructor(private readonly options: ReactionChunkStagerOptions) {}

  /** Reports the users and pages staged so far to the owning history source. */
  public reportActivity(): void {
    this.options.onActivity?.({
      reactionUsers: this.reactionUsers,
      reactionPages: this.reactionPages,
    });
  }

  /** Stages one page, writing the batch once it reaches the limits. */
  public async stage({ emoji, kind, page, userIds }: StagedPage): Promise<void> {
    const type = kind === 'normal' ? 0 : 1;
    this.staged.push({
      messageId: this.options.messageId,
      channelId: this.options.channelId,
      emojiKey: this.options.keyOf(emoji),
      type,
      generation: this.options.generation,
      chunk: page,
      userIds,
      observedAt: Date.now(),
    });
    this.stagedBytes += userIds.length * 24 + 256;
    this.chunks.set(`${emoji}:${type}`, page + 1);
    this.reactionUsers += userIds.length;
    this.reactionPages += 1;
    if (
      this.staged.length >= ARCHIVE_LIMITS.batchDocuments ||
      this.stagedBytes >= ARCHIVE_LIMITS.batchBytes / 2
    )
      await this.flush();
    this.reportActivity();
  }

  /** Writes the pages staged since the last write. */
  public async flush(): Promise<void> {
    if (this.staged.length === 0) return;
    const batch = this.staged;
    const bytes = this.stagedBytes;
    this.staged = [];
    this.stagedBytes = 0;
    const { state } = this.options;
    await state.storage.withReservation(bytes * 2 + 4096, true, () =>
      mutateArchive(state, () => state.repos.reactions.stageReactions(batch)),
    );
  }

  /** The stream key and staged chunk count of each list a refresh read. */
  public published(
    streams: readonly { readonly emoji: string; readonly kind: 'normal' | 'burst' }[],
  ): ArchiveReactionStream[] {
    return streams.map((stream) => {
      const type = stream.kind === 'normal' ? 0 : 1;
      return {
        key: reactionStreamKey(this.options.keyOf(stream.emoji), type),
        chunks: this.chunks.get(`${stream.emoji}:${type}`) ?? 0,
      };
    });
  }
}
