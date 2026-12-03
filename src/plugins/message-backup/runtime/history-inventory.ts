import type { Client, Guild, GuildBasedChannel } from 'discord.js';
import {
  historyPermissionGap,
  isForbiddenDiscordError,
  isKnownDiscoveryGap,
  isMessageLocation,
  isPermissionGap,
  isThreadParent,
  type DiscoveryLocation,
} from '../flow/discovery';
import type { Logger } from '../../../core/logger';
import { collectChannels } from '../internal/collect-channels';
import type { HistoryHooks } from './history-hooks';
import type { HistoryScanLedger } from './history-ledger';

/** Channel types that hold no messages themselves: categories, directories, forums, media. */
const CONTAINER_CHANNEL_TYPES: readonly number[] = [4, 14, 15, 16];

type InventoryHooks = Pick<
  HistoryHooks,
  'request' | 'concurrency' | 'signal' | 'inventory' | 'revalidated'
>;

/**
 * One inventory of the guild's history sources. Discovered locations and gaps are
 * reported through `hooks.inventory`; known sources the inventory missed are fetched
 * again, so a source that lost access, was deleted or is now hidden is classified
 * rather than silently dropped. Resolves to the readable sources in discovery order.
 */
export const sweepHistoryInventory = async (
  guild: Guild,
  client: Client,
  logger: Logger,
  hooks: InventoryHooks,
  ledger: HistoryScanLedger,
  sweep: number,
): Promise<GuildBasedChannel[]> => {
  const inventory = await collectChannels(guild, logger, {
    request: (key, operation) => hooks.request(key, operation, hooks.signal),
    concurrency: hooks.concurrency,
    signal: hooks.signal,
  });
  const gaps = inventory.gaps ?? [];
  const readable = new Set(inventory.channels.map((channel) => channel.id));
  for (const gap of gaps) {
    const text = gap.channelId === undefined ? gap.reason : `${gap.channelId}: ${gap.reason}`;
    if (isKnownDiscoveryGap(gap)) ledger.gap(text);
    else ledger.issue(text);
    // A gap of a source the inventory still reads concerns its threads, not the source.
    if (isKnownDiscoveryGap(gap) && gap.channelId !== undefined && !readable.has(gap.channelId))
      ledger.confirmGap(gap.channelId);
  }
  const locationMap = new Map<string, DiscoveryLocation>(
    inventory.channels.map((channel) => [
      channel.id,
      { id: channel.id, type: channel.type, source: channel },
    ]),
  );
  for (const location of inventory.locations ?? []) locationMap.set(location.id, location);
  const locations = [...locationMap.values()];
  await hooks.inventory?.(
    locations,
    gaps,
    inventory.channels.map((channel) => channel.id),
  );
  const present = new Set(locations.map((location) => location.id));
  for (const location of locations) ledger.addKnown(location.id);
  const discovered = new Map<string, GuildBasedChannel>(
    inventory.channels.map((channel) => [channel.id, channel as GuildBasedChannel]),
  );
  const found = (channel: GuildBasedChannel): void => {
    discovered.set(channel.id, channel);
  };
  for (const channelId of ledger.knownIds) {
    if (present.has(channelId) || hooks.signal.aborted) continue;
    const request = { channelId, sweep, found };
    if ((await revalidateKnownSource(guild, client, hooks, ledger, request)) === 'stopped') break;
  }
  return [...discovered.values()];
};

/** A known source to revalidate, and where a still-readable one is handed back. */
interface KnownSourceRequest {
  readonly channelId: string;
  readonly sweep: number;
  readonly found: (channel: GuildBasedChannel) => void;
}

/**
 * Fetches a known source the inventory missed and classifies it. A source that is
 * still readable goes to `found` before `hooks.revalidated` hears of it; the other
 * classifications go to `hooks.revalidated` and the ledger. Resolves to `'stopped'`
 * when the scan was aborted meanwhile.
 */
export const revalidateKnownSource = async (
  guild: Guild,
  client: Client,
  hooks: Pick<HistoryHooks, 'request' | 'signal' | 'revalidated'>,
  ledger: HistoryScanLedger,
  { channelId, sweep, found }: KnownSourceRequest,
): Promise<'stopped' | undefined> => {
  try {
    if (!/^\d+$/.test(channelId)) throw new Error('invalid-prior-channel-id');
    const channel = await hooks.request(`discovery:known:${channelId}:${sweep}`, () =>
      client.channels.fetch(channelId, { force: true }),
    );
    if (channel === null || !('guild' in channel) || channel.guild.id !== guild.id)
      throw new Error('known-channel-not-materialized-in-guild');
    if (isThreadParent(channel))
      ledger.issue(
        `${channelId}: known-thread-parent-missing-from-inventory; archived-thread discovery unresolved`,
      );
    if (!isMessageLocation(channel)) {
      if (typeof channel.type !== 'number' || !CONTAINER_CHANNEL_TYPES.includes(channel.type))
        ledger.gap(`${channelId}: unsupported-known-channel-type`);
      await hooks.revalidated?.(channelId, 'unknown', channel);
      return undefined;
    }
    const reason = historyPermissionGap(channel);
    if (reason !== undefined) {
      if (isPermissionGap(reason)) {
        ledger.gap(`${channelId}: ${reason}`);
        ledger.confirmGap(channelId);
      } else ledger.sourceIssue(channelId, `${channelId}: ${reason}`);
      await hooks.revalidated?.(channelId, 'denied', channel, reason);
      return undefined;
    }
    if (!('messages' in channel)) throw new Error('known-message-channel-unreadable');
    found(channel);
    await hooks.revalidated?.(channelId, 'readable', channel);
    return undefined;
  } catch (error) {
    if (hooks.signal.aborted) return 'stopped';
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 10003) {
      ledger.forgetKnown(channelId);
      ledger.confirmGap(channelId);
      await hooks.revalidated?.(channelId, 'deleted', undefined, 'discord-unknown-channel');
      return undefined;
    }
    const denied = isForbiddenDiscordError(error);
    const reason = String(error);
    if (denied) {
      ledger.gap(`${channelId}: ${reason}`);
      ledger.confirmGap(channelId);
    } else ledger.sourceIssue(channelId, `${channelId}: ${reason}`);
    await hooks.revalidated?.(channelId, denied ? 'denied' : 'unknown', undefined, reason);
    return undefined;
  }
};
