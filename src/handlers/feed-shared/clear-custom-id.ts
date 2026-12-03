/**
 * The customId contract between `/feed unsubscribe`'s confirmation
 * prompt and the `feed_clear` button handler that answers it.
 *
 * Encoding and decoding live together: the command writes the id and the
 * button reads it back, and a format the two disagreed about would
 * surface as a silently dead button rather than as an error.
 *
 * A button is a public component, so the payload carries no authority:
 * it names the channel to clear and the member who asked, and the
 * confirm path re-derives every permission from scratch.
 */
import { decodeId, encodeId } from '../../infra/discord/custom-id';

/** Handler name, and the customId's leading segment. */
export const FEED_CLEAR_ID = 'feed_clear';

/** The prompt's two answers. */
export type FeedClearAction = 'confirm' | 'cancel';

/** What the confirmation prompt is about, as carried by the customId. */
export interface FeedClearScope {
  readonly channelId: string;
  /** The member who ran `/feed unsubscribe`; the only one who may answer. */
  readonly invokerId: string;
}

/** `feed_clear|<action>|<channelId>|<invokerId>`. */
export const encodeFeedClearCustomId = (action: FeedClearAction, scope: FeedClearScope): string =>
  encodeId(FEED_CLEAR_ID, action, scope.channelId, scope.invokerId);

/**
 * Read an answer back, or `undefined` when the id is not one this build
 * writes. A malformed id is not an error to report: it belongs to an
 * older deployment or another bot, and the caller refuses rather than
 * guessing at a channel to clear.
 */
export const decodeFeedClearCustomId = (
  customId: string,
): (FeedClearScope & { readonly action: FeedClearAction }) | undefined => {
  const [action, channelId, invokerId] = decodeId(customId, FEED_CLEAR_ID, 3) ?? [];
  if (action !== 'confirm' && action !== 'cancel') return undefined;
  if (!channelId || !invokerId) return undefined;
  return { action, channelId, invokerId };
};
