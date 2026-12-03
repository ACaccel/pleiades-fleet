/**
 * Coalesced redraws of open `/vote timeout` and `/thread voteban` cards. A
 * ballot schedules a redraw; the judgement and cancellation draw the
 * closed card through {@link settleVoteCard}, which waits for a redraw in
 * flight and replaces a pending one, so a closed card is never redrawn
 * as open.
 */
import type { ContainerBuilder } from 'discord.js';

import { logError } from '../../core/logger';
import { unwrap } from '../../core/result';
import { v2Edit } from '../../infra/discord/v2';
import type { ModerationVote } from '../../persistence/repositories/moderation-vote.repo';
import type { ModerationVoteDeps } from './deps';

/** Card-refresher keys of vote cards; the plugin drops them by this prefix on shutdown. */
export const VOTE_CARD_PREFIX = 'vote-card:';
const voteCardKey = (voteId: string): string => `${VOTE_CARD_PREFIX}${voteId}`;

type VoteKind = ModerationVote['kind'];
type VoteOfKind<K extends VoteKind> = Extract<ModerationVote, { readonly kind: K }>;

const isKind = <K extends VoteKind>(vote: ModerationVote, kind: K): vote is VoteOfKind<K> =>
  vote.kind === kind;

/** Redraw the card of a vote that is still open, from the stored ballots. */
const redrawOpenCard = async <K extends VoteKind>(
  deps: ModerationVoteDeps,
  guildId: string,
  voteId: string,
  kind: K,
  render: (vote: VoteOfKind<K>) => ContainerBuilder,
): Promise<void> => {
  const repo = deps.registry.getRepos(guildId)?.moderationVote;
  if (!repo) return;
  const vote = unwrap(await repo.find(deps.botId, voteId));
  // A judging or closed vote belongs to the judgement or cancellation.
  if (vote?.status !== 'open' || !vote.messageId || !isKind(vote, kind)) return;
  const channel =
    deps.client.channels.cache.get(vote.channelId) ??
    (await deps.client.channels.fetch(vote.channelId).catch(() => null));
  if (!channel?.isSendable()) return;
  const message = await channel.messages.fetch(vote.messageId);
  await message.edit(v2Edit([render(vote)]));
};

/** Schedule a coalesced redraw of an open vote's card after a ballot. */
export const requestVoteCardRefresh = <K extends VoteKind>(
  deps: ModerationVoteDeps,
  guildId: string,
  voteId: string,
  kind: K,
  render: (vote: VoteOfKind<K>) => ContainerBuilder,
): void => {
  deps.cardRefresher.request(voteCardKey(voteId), async () => {
    await redrawOpenCard(deps, guildId, voteId, kind, render).catch((error: unknown) =>
      logError(deps.logger, guildId, error),
    );
  });
};

/** Run the closing edit of a vote's card after any redraw in flight, instead of any pending one. */
export const settleVoteCard = <T>(
  deps: Pick<ModerationVoteDeps, 'cardRefresher'>,
  voteId: string,
  edit: () => Promise<T>,
): Promise<T> => deps.cardRefresher.settle(voteCardKey(voteId), edit);
