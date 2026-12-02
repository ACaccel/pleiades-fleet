/**
 * The winner ping is one plain-text message, which Discord caps at 100
 * mentions and 2000 characters; 50 winners stays well inside both.
 */
export const MAX_GIVEAWAY_WINNERS = 50;

/**
 * The winner count typed into the giveaway form, or `undefined` when it is
 * not a whole number from 1 to {@link MAX_GIVEAWAY_WINNERS}. `Number(...)`
 * (not parseInt) rejects trailing junk like "3abc" instead of reading 3.
 */
export const parseWinnerCount = (raw: string): number | undefined => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value <= MAX_GIVEAWAY_WINNERS ? value : undefined;
};
