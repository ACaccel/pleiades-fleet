/**
 * Minimum gap between avatar changes. Discord limits how often an account
 * may change its avatar, so the guard is per bot account, not per guild.
 */
export const AVATAR_COOLDOWN_MS = 10 * 60_000;

const lastChangeByBot = new Map<string, number>();

export type AvatarReservation =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly readyAt: number };

/**
 * Claim the next avatar change for `botId`, synchronously so concurrent
 * invocations cannot both pass. `release` undoes the claim when nothing
 * reached Discord.
 */
export const reserveAvatarChange = (botId: string, now = Date.now()): AvatarReservation => {
  const readyAt = (lastChangeByBot.get(botId) ?? -Infinity) + AVATAR_COOLDOWN_MS;
  if (now < readyAt) return { ok: false, readyAt };
  const previous = lastChangeByBot.get(botId);
  lastChangeByBot.set(botId, now);
  return {
    ok: true,
    release: () => {
      if (previous === undefined) lastChangeByBot.delete(botId);
      else lastChangeByBot.set(botId, previous);
    },
  };
};

/** Forget every claim; for tests. */
export const resetAvatarCooldown = (): void => lastChangeByBot.clear();
