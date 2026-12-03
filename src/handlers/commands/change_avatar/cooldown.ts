/**
 * Minimum gap between persona switches in one server. Discord limits how
 * often a bot may change its server profile, so the guard is per bot and
 * server; the length is the server's `personas.cooldownMinutes`.
 */
const lastChangeByServer = new Map<string, number>();

export type AvatarReservation =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly readyAt: number };

/**
 * Claim the next switch for `botId` in `guildId`, synchronously so
 * concurrent invocations cannot both pass. `release` undoes the claim when
 * nothing reached Discord.
 */
export const reserveAvatarChange = (
  botId: string,
  guildId: string,
  cooldownMs: number,
  now = Date.now(),
): AvatarReservation => {
  const key = `${botId}:${guildId}`;
  const previous = lastChangeByServer.get(key);
  const readyAt = (previous ?? -Infinity) + cooldownMs;
  if (now < readyAt) return { ok: false, readyAt };
  lastChangeByServer.set(key, now);
  return {
    ok: true,
    release: () => {
      if (previous === undefined) lastChangeByServer.delete(key);
      else lastChangeByServer.set(key, previous);
    },
  };
};

/** Forget every claim; for tests. */
export const resetAvatarCooldown = (): void => lastChangeByServer.clear();
