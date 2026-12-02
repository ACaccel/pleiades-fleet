import type { Collection, Message } from 'discord.js';

import type { VoteThresholdMode } from '../../core/guild-settings';

/** The floor for every threshold, so a quiet channel never lets one voter decide. */
const MIN_VOTE_THRESHOLD = 2;
/** Discord returns at most 100 messages per request. */
const SCAN_PAGE_SIZE = 100;
/** Ten requests bound the scan at 1000 messages. */
const SCAN_PAGE_LIMIT = 10;

export interface ActiveAuthorCount {
  readonly count: number;
  /** The scan stopped at its message limit before reaching `since`; `count` is a lower bound. */
  readonly capped: boolean;
}

interface MessageSource {
  readonly messages: {
    fetch(options: { limit: number; before?: string }): Promise<Collection<string, Message>>;
  };
}

const olderId = (left: string, right: string): string =>
  BigInt(left) < BigInt(right) ? left : right;

/**
 * Count distinct human authors who posted in `channel` since `since`,
 * reading at most 1000 messages from the Discord API. Bots, webhooks,
 * system messages and `excluded` users are not counted.
 */
export const countActiveAuthors = async (
  channel: MessageSource,
  since: number,
  excluded: ReadonlySet<string>,
): Promise<ActiveAuthorCount> => {
  const authors = new Set<string>();
  let before: string | undefined;
  for (let page = 0; page < SCAN_PAGE_LIMIT; page++) {
    const batch = await channel.messages.fetch({
      limit: SCAN_PAGE_SIZE,
      ...(before === undefined ? {} : { before }),
    });
    let reachedStart = false;
    let oldest: string | undefined;
    for (const message of batch.values()) {
      oldest = oldest === undefined ? message.id : olderId(oldest, message.id);
      if (message.createdTimestamp < since) {
        reachedStart = true;
        continue;
      }
      if (message.author.bot || message.webhookId || message.system) continue;
      if (!excluded.has(message.author.id)) authors.add(message.author.id);
    }
    if (reachedStart || batch.size < SCAN_PAGE_SIZE || oldest === undefined) {
      return { count: authors.size, capped: false };
    }
    if (oldest === before) throw new Error('Message history pagination did not advance');
    before = oldest;
  }
  return { count: authors.size, capped: true };
};

/** The votes a poll needs: the fixed value, or a share of the active authors. */
export const requiredVotes = (
  mode: VoteThresholdMode,
  fixed: number,
  ratioPercent: number,
  active: number,
): number =>
  mode === 'fixed' ? fixed : Math.max(MIN_VOTE_THRESHOLD, Math.ceil((active * ratioPercent) / 100));
