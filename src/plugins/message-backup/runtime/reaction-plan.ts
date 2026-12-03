import { reactionStreamKey } from '../../../core/archive/normalize';
import type { ArchiveMessage } from '../../../core/archive/types';
import { rawReactions, type RawReaction, type ReactionRefreshScope } from './reaction-scope';

type ReactionKind = 'normal' | 'burst';

/** One membership list request of a refresh (see `fetchReactionMemberships`). */
export interface ReactionStreamRequest {
  readonly emoji: string;
  readonly kinds: ReactionKind[];
  /** Kinds the current source evidence proves empty. */
  readonly emptyKinds?: ReactionKind[];
}

/**
 * The reactions a refresh rereads: all of the message's identifiable reactions, or
 * those a partial scope targets. `removedKeys` are targeted reactions the message no
 * longer has.
 */
export const targetedReactions = (
  raw: Record<string, unknown>,
  scope: ReactionRefreshScope,
): { reactions: RawReaction[]; removedKeys: string[] } => {
  // A reaction without an emoji ID or name has no identity and is not refreshed.
  const present = rawReactions(raw);
  const targeted = scope.kind === 'some' ? new Set(scope.keys) : undefined;
  if (targeted === undefined) return { reactions: present, removedKeys: [] };
  return {
    reactions: present.filter((reaction) => targeted.has(reaction.key)),
    removedKeys: [...targeted].filter((key) => !present.some((reaction) => reaction.key === key)),
  };
};

/** Members the reactions report in total, or `undefined` when one carries no count. */
export const expectedMembers = (reactions: readonly RawReaction[]): number | undefined =>
  reactions.every(
    (reaction) => typeof reaction.count === 'number' || reaction.count_details !== undefined,
  )
    ? reactions.reduce(
        (sum, reaction) =>
          sum +
          (reaction.count_details === undefined
            ? (reaction.count ?? 0)
            : reaction.count_details.normal + reaction.count_details.burst),
        0,
      )
    : undefined;

/**
 * The list kinds to read for a reaction. A partial refresh of one type also reads
 * the other when `stored` has no complete list of it yet.
 */
export const reactionKinds =
  (scope: ReactionRefreshScope, stored: ArchiveMessage | null | undefined) =>
  (key: string): ReactionKind[] => {
    if (scope.kind !== 'some' || scope.type === undefined) return ['normal', 'burst'];
    const other = scope.type === 0 ? 1 : 0;
    return stored?.reactionGenerations?.[reactionStreamKey(key, other)]?.complete === true
      ? [scope.type === 0 ? 'normal' : 'burst']
      : ['normal', 'burst'];
  };

/**
 * The membership requests for the reactions, and the reaction key of each request's
 * emoji. Empty kinds are proven only while `fresh` holds for the source evidence.
 */
export const reactionStreams = (
  reactions: readonly RawReaction[],
  kindsOf: (key: string) => ReactionKind[],
  fresh: () => boolean,
): { streams: ReactionStreamRequest[]; keyOf: (emoji: string) => string } => {
  const streams = reactions.map((reaction) => ({
    emoji: reaction.emoji.id
      ? `${reaction.emoji.name ?? '_'}:${reaction.emoji.id}`
      : (reaction.emoji.name ?? ''),
    kinds: kindsOf(reaction.key),
    ...(fresh()
      ? {
          emptyKinds: (['normal', 'burst'] as const).filter(
            (kind) => reaction.count_details?.[kind] === 0 || reaction.count === 0,
          ),
        }
      : {}),
  }));
  const canonicalKeys = new Map(
    reactions.map((reaction, index) => [streams[index]?.emoji, reaction.key]),
  );
  const keyOf = (emoji: string): string => {
    const key = canonicalKeys.get(emoji);
    if (key === undefined) throw new TypeError('Reaction stream without a reaction key');
    return key;
  };
  return { streams, keyOf };
};
