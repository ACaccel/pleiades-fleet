/**
 * Usage aggregation for one bot in one guild over a digest period.
 *
 * - Uses: member-triggered rows (`interaction` and `response` kinds), the
 *   same quantity as each member's `interactions` counter.
 * - Active members sent messages; users used the bot. Reach is users over
 *   active members, absent where no messages were counted (a guild whose
 *   messages the bot does not see, or days imported from logs).
 * - Share is bot responses over human messages.
 * - Retention is the share of the previous period's users who used the bot
 *   again in this one.
 */
import type { MemberUsageTotal, UsageDayCount } from '../../persistence/repositories';

/** Change from the previous period. */
export type UsageChange =
  | { readonly kind: 'new' }
  | { readonly kind: 'same' }
  | { readonly kind: 'up' | 'down'; readonly percent: number };

interface FeatureCount {
  readonly feature: string;
  readonly count: number;
}

interface FeatureTotal extends FeatureCount {
  /** Uses in the previous period. */
  readonly previous: number;
}

export interface UsageStats {
  readonly active: number;
  readonly users: number;
  /**
   * Member ids of the users, so a digest can count distinct people across
   * guilds; never rendered.
   */
  readonly userIds: readonly string[];
  /** Whether any member row exists for the period (days imported from logs have none). */
  readonly hasMembers: boolean;
  /** `undefined` without message counts. */
  readonly reach: number | undefined;
  readonly uses: number;
  readonly previousUses: number;
  readonly change: UsageChange;
  readonly messages: number;
  readonly responses: number;
  readonly broadcasts: number;
  /** Bot responses over human messages; `undefined` without messages. */
  readonly share: number | undefined;
  /** Uses per user. */
  readonly perUser: number | undefined;
  /** Previous-period users who came back; `undefined` without previous users. */
  readonly retention: number | undefined;
  /** Users in the previous period, the retention denominator. */
  readonly previousUsers: number;
  /** Previous-period users who came back, the retention numerator. */
  readonly returned: number;
  /** Every feature used this period, largest first, with its previous-period uses. */
  readonly features: readonly FeatureTotal[];
  /** Features used this period and not in the previous one, largest first. */
  readonly newFeatures: readonly FeatureCount[];
  /** Uses on each day of the period, oldest first. */
  readonly dailyUses: readonly number[];
  /** No member used the bot and no message was counted. */
  readonly inactive: boolean;
}

export interface UsageStatsInput {
  readonly days: readonly string[];
  readonly current: readonly UsageDayCount[];
  readonly previous: readonly UsageDayCount[];
  readonly currentMembers: readonly MemberUsageTotal[];
  readonly previousMembers: readonly MemberUsageTotal[];
}

const isUse = (row: UsageDayCount): boolean =>
  row.kind === 'interaction' || row.kind === 'response';

const sum = (rows: readonly UsageDayCount[], keep: (row: UsageDayCount) => boolean): number =>
  rows.reduce((total, row) => (keep(row) ? total + row.count : total), 0);

const featureTotals = (rows: readonly UsageDayCount[]): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (isUse(row) && row.count > 0)
      totals.set(row.feature, (totals.get(row.feature) ?? 0) + row.count);
  }
  return totals;
};

const ranked = (totals: Iterable<[string, number]>): FeatureCount[] =>
  [...totals]
    .map(([feature, count]) => ({ feature, count }))
    .sort((a, b) => b.count - a.count || a.feature.localeCompare(b.feature));

/** The change from `previous` to `current`, in whole percent. */
export const usageChange = (current: number, previous: number): UsageChange => {
  if (previous === 0) return current === 0 ? { kind: 'same' } : { kind: 'new' };
  const percent = Math.round(((current - previous) / previous) * 100);
  if (percent === 0) return { kind: 'same' };
  return percent > 0 ? { kind: 'up', percent } : { kind: 'down', percent: -percent };
};

const ratio = (numerator: number, denominator: number): number | undefined =>
  denominator > 0 ? numerator / denominator : undefined;

export const computeUsageStats = (input: UsageStatsInput): UsageStats => {
  const { current, previous, currentMembers, previousMembers } = input;
  const uses = sum(current, isUse);
  const previousUses = sum(previous, isUse);
  const messages = sum(current, (row) => row.kind === 'baseline');
  const responses = sum(current, (row) => row.kind === 'response');
  const broadcasts = sum(current, (row) => row.kind === 'broadcast');
  const active = currentMembers.filter((member) => member.messages > 0).length;
  const userIds = new Set(
    currentMembers.filter((member) => member.interactions > 0).map((member) => member.member),
  );
  const previousUsers = previousMembers.filter((member) => member.interactions > 0);
  const returned = previousUsers.filter((member) => userIds.has(member.member)).length;
  const totals = featureTotals(current);
  const previousTotals = featureTotals(previous);
  return {
    active,
    users: userIds.size,
    userIds: [...userIds].sort(),
    hasMembers: currentMembers.length > 0,
    reach: active > 0 ? Math.min(1, userIds.size / active) : undefined,
    uses,
    previousUses,
    change: usageChange(uses, previousUses),
    messages,
    responses,
    broadcasts,
    share: ratio(responses, messages),
    perUser: ratio(uses, userIds.size),
    retention: ratio(returned, previousUsers.length),
    previousUsers: previousUsers.length,
    returned,
    features: ranked(totals).map((entry) => ({
      ...entry,
      previous: previousTotals.get(entry.feature) ?? 0,
    })),
    newFeatures: ranked([...totals].filter(([feature]) => !previousTotals.has(feature))),
    dailyUses: input.days.map((day) => sum(current, (row) => row.day === day && isUse(row))),
    inactive: uses === 0 && messages === 0,
  };
};
