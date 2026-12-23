/**
 * Finding the guild and channel a vote is judged in.
 *
 * A vote is closed as cancelled only when Discord says its guild or channel
 * was deleted. Any other lookup failure (outage, rate limit, lost access) is
 * `unavailable`, so the service leaves the vote open and judges it later
 * instead of closing it without a judgement or a published result.
 */
import type { Guild } from 'discord.js';

import { isUnknownChannelError, isUnknownGuildError } from '../../infra/discord/unknown-resource';
import type { ModerationVoteDeps } from './deps';

export type VenueLookup<T> =
  | { readonly status: 'found'; readonly value: T }
  | { readonly status: 'gone' }
  | { readonly status: 'unavailable'; readonly error: unknown };

export const venueFound = <T>(value: T): VenueLookup<T> => ({ status: 'found', value });
export const VENUE_GONE: VenueLookup<never> = { status: 'gone' };

/** Classify a failed channel lookup: deleted means gone, anything else may clear. */
export const channelLookupFailure = (error: unknown): VenueLookup<never> =>
  isUnknownChannelError(error) ? VENUE_GONE : { status: 'unavailable', error };

/** The vote's guild, from the cache or the API. */
export const resolveVoteGuild = async (
  deps: Pick<ModerationVoteDeps, 'client'>,
  guildId: string,
): Promise<VenueLookup<Guild>> => {
  const cached = deps.client.guilds.cache.get(guildId);
  if (cached) return venueFound(cached);
  try {
    return venueFound(await deps.client.guilds.fetch(guildId));
  } catch (error) {
    return isUnknownGuildError(error) ? VENUE_GONE : { status: 'unavailable', error };
  }
};
