import type { Client, Guild, GuildBasedChannel } from 'discord.js';
import { runArchiveSources } from '../flow/scheduler';
import type { Logger } from '../../../core/logger';
import { ArchivePipelineBudget } from '../flow/pipeline';
import type { HistoryHooks, HistoryResult, HistorySourceStep } from './history-hooks';
import { sweepHistoryInventory } from './history-inventory';
import { HistoryScanLedger } from './history-ledger';
import { HistorySourceScanner } from './history-source';
import { ARCHIVE_SOURCE_RETRY } from './source-failure';

/** One sweep's sources in the order `hooks.order` gives, else in discovery order. */
const orderSources = async (
  channels: readonly GuildBasedChannel[],
  hooks: Pick<HistoryHooks, 'order' | 'signal'>,
  logger: Logger,
): Promise<readonly GuildBasedChannel[]> => {
  if (hooks.order === undefined || hooks.signal.aborted) return channels;
  try {
    const ordered = await hooks.order(channels);
    const ids = new Set(ordered.map((channel) => channel.id));
    if (ordered.length === channels.length && channels.every((channel) => ids.has(channel.id)))
      return ordered;
    logger.warn(
      { sources: channels.length, ordered: ordered.length },
      'Archive source order dropped or repeated sources; keeping discovery order',
    );
  } catch (error) {
    logger.warn({ err: error }, 'Archive source order failed; keeping discovery order');
  }
  return channels;
};

/**
 * Scans every history source of the guild in two sweeps: discovery, then a
 * verification inventory that catches threads created or revealed during a long
 * pass and retries sources that failed. Sources run through
 * {@link HistorySourceScanner}; {@link HistoryScanLedger} keeps the state across sweeps.
 */
export const scanArchiveHistory = async (
  guild: Guild,
  client: Client,
  logger: Logger,
  hooks: HistoryHooks,
): Promise<HistoryResult> => {
  const ledger = new HistoryScanLedger({
    guildId: guild.id,
    logger,
    retry: hooks.sourceRetry ?? ARCHIVE_SOURCE_RETRY,
    hooks,
  });
  const sources = new HistorySourceScanner({
    client,
    hooks,
    pipeline: hooks.pipelineBudget ?? new ArchivePipelineBudget(),
    onCommitted: (count) => ledger.committed(count),
  });
  for (let sweep = 0; sweep < 2; sweep += 1) {
    try {
      await hooks.afterPage();
    } catch (error) {
      if (!hooks.signal.aborted) throw error;
      break;
    }
    if (hooks.signal.aborted) break;
    hooks.phase?.(sweep === 0 ? 'discovery' : 'verification');
    const discovered = await sweepHistoryInventory(guild, client, logger, hooks, ledger, sweep);
    hooks.discovered?.(discovered.map((channel) => channel.id));
    const unfinished = discovered.filter((channel) => !ledger.isCompleted(channel.id));
    const pending = await orderSources(unfinished, hooks, logger);
    ledger.beginSweep();
    hooks.phase?.('history');
    await runArchiveSources(
      pending,
      async (channel) => {
        if (hooks.signal.aborted) return undefined;
        const position: { step: HistorySourceStep } = { step: 'loading' };
        try {
          await sources.scan(channel, position);
          ledger.succeeded(channel.id);
          return undefined;
        } catch (error) {
          return ledger.failed(channel, position.step, error);
        }
      },
      hooks.concurrency,
      hooks.signal,
    );
    if (hooks.signal.aborted) break;
  }
  hooks.phase?.('verification');
  return ledger.finish();
};
