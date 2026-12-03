/**
 * When and how a server's profile rotation acts: pure decisions over the
 * server's preferences, the persisted rotation state and the clock.
 */
import type { GuildProfile, GuildSettings } from '../../../core/guild-settings';

/** What the plugin persists for a server while a rotation is active. */
export interface RotationState {
  /** The server name before the rotation started, restored afterwards. */
  readonly originalName: string;
  /** Whether the server had an icon then; its bytes are kept beside the state. */
  readonly originalIcon: boolean;
  /** Earliest time of the next profile change, or of a retry after a failure. */
  readonly nextAt: number;
  readonly lastProfile: string | null;
  /** Consecutive failed Discord edits; each doubles the wait before the next. */
  readonly failures: number;
}

export type RotationStep =
  | { readonly kind: 'idle' }
  | { readonly kind: 'start' }
  | { readonly kind: 'wait' }
  | { readonly kind: 'rotate'; readonly profile: GuildProfile }
  | { readonly kind: 'restore' };

const MINUTE_MS = 60_000;
/** The first retry waits ten minutes; later ones double up to six hours. */
const FIRST_RETRY_MS = 10 * MINUTE_MS;
const LONGEST_RETRY_MS = 6 * 60 * MINUTE_MS;

/** The calendar date `YYYY-MM-DD` of `now` in `timeZone`. */
export const localDate = (now: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

/** Whether `today` falls inside the optional inclusive date range. */
export const withinDates = (today: string, start: string | null, end: string | null): boolean =>
  (start === null || today >= start) && (end === null || today <= end);

/** A uniformly random delay between the rotation's minimum and maximum interval. */
export const rotationDelay = (
  rotation: Pick<GuildSettings['profileRotation'], 'minIntervalMinutes' | 'maxIntervalMinutes'>,
  random: () => number,
): number =>
  Math.round(
    (rotation.minIntervalMinutes +
      random() * (rotation.maxIntervalMinutes - rotation.minIntervalMinutes)) *
      MINUTE_MS,
  );

/** The wait after the `failures`-th consecutive failure. */
export const retryDelay = (failures: number): number =>
  Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1), LONGEST_RETRY_MS);

/** A random profile, never the last one shown while there is another. */
export const pickProfile = (
  profiles: readonly GuildProfile[],
  last: string | null,
  random: () => number,
): GuildProfile | undefined => {
  const candidates =
    profiles.length > 1 ? profiles.filter((profile) => profile.name !== last) : profiles;
  return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];
};

/**
 * The next step for one server. A rotation runs while it is enabled, has a
 * profile and today is inside its date range; otherwise an active one is
 * restored at once, unless a failed restore is still waiting to retry.
 */
export const planRotation = (input: {
  readonly rotation: GuildSettings['profileRotation'];
  readonly state: RotationState | undefined;
  readonly now: number;
  readonly today: string;
  readonly random: () => number;
}): RotationStep => {
  const { rotation, state, now } = input;
  const running =
    rotation.enabled &&
    rotation.profiles.length > 0 &&
    withinDates(input.today, rotation.startDate, rotation.endDate);
  if (!running) {
    if (state === undefined) return { kind: 'idle' };
    return state.failures > 0 && now < state.nextAt ? { kind: 'wait' } : { kind: 'restore' };
  }
  if (state === undefined) return { kind: 'start' };
  if (now < state.nextAt) return { kind: 'wait' };
  const profile = pickProfile(rotation.profiles, state.lastProfile, input.random);
  return profile ? { kind: 'rotate', profile } : { kind: 'wait' };
};
