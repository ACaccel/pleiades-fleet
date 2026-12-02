import { DISCORD_EPOCH_MS, snowflakeAt } from '../../../core/archive/normalize';

/** Exclusive upper snowflake bound includes every message created in the cutoff millisecond. */
export function historyBefore(cutoff: Date): string {
  const millis = cutoff.getTime();
  if (!Number.isSafeInteger(millis) || millis < DISCORD_EPOCH_MS)
    throw new Error('invalid-history-cutoff');
  return snowflakeAt(millis + 1).toString();
}

export function inHistoryScope(messageId: string, cutoff: Date): boolean {
  return BigInt(messageId) < BigInt(historyBefore(cutoff));
}
