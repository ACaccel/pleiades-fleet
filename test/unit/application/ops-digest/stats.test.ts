/** Usage aggregation: reach, share, retention, per-user uses, deltas and feature totals. */
import { describe, expect, it } from 'vitest';

import { computeUsageStats, usageChange } from '../../../../src/application/ops-digest/stats';
import type { UsageDayCount } from '../../../../src/persistence/repositories';

const D1 = '2026-12-05';
const D2 = '2026-12-06';
const row = (day: string, feature: string, kind: UsageDayCount['kind'], count: number) => ({
  day,
  feature,
  kind,
  count,
});

describe('usageChange', () => {
  it.each([
    [120, 100, { kind: 'up', percent: 20 }],
    [80, 100, { kind: 'down', percent: 20 }],
    [100, 100, { kind: 'same' }],
    [5, 0, { kind: 'new' }],
    [0, 0, { kind: 'same' }],
    [1001, 1000, { kind: 'same' }],
  ])('%i after %i', (current, previous, expected) => {
    expect(usageChange(current, previous)).toEqual(expected);
  });
});

describe('computeUsageStats', () => {
  const current = [
    row(D1, 'guild:messages', 'baseline', 100),
    row(D2, 'guild:messages', 'baseline', 100),
    row(D1, 'cmd:/talk', 'interaction', 10),
    row(D2, 'cmd:/talk', 'interaction', 5),
    row(D2, 'auto_reply:keyword', 'response', 20),
    row(D2, 'preview:x', 'response', 4),
    row(D2, 'btn:giveaway', 'interaction', 1),
    row(D2, 'feed:post:x', 'broadcast', 7),
  ];
  const previous = [row('2026-12-03', 'cmd:/talk', 'interaction', 32)];
  const members = [
    { member: 'a', messages: 10, interactions: 3 },
    { member: 'b', messages: 5, interactions: 0 },
    { member: 'c', messages: 1, interactions: 1 },
    { member: 'd', messages: 0, interactions: 2 },
  ];
  const previousMembers = [
    { member: 'a', messages: 1, interactions: 1 },
    { member: 'x', messages: 3, interactions: 4 },
    { member: 'y', messages: 3, interactions: 0 },
  ];

  it('computes reach, share, retention and per-user uses', () => {
    const stats = computeUsageStats({
      days: [D1, D2],
      current,
      previous,
      currentMembers: members,
      previousMembers,
    });
    expect(stats).toMatchObject({
      active: 3,
      users: 3,
      reach: 1,
      uses: 40,
      previousUses: 32,
      change: { kind: 'up', percent: 25 },
      messages: 200,
      responses: 24,
      broadcasts: 7,
      share: 0.12,
      retention: 0.5,
      dailyUses: [10, 30],
      inactive: false,
    });
    expect(stats.perUser).toBeCloseTo(40 / 3);
    expect(stats).toMatchObject({
      userIds: ['a', 'c', 'd'],
      hasMembers: true,
      previousUsers: 2,
      returned: 1,
    });
    expect(stats.features).toEqual([
      { feature: 'auto_reply:keyword', count: 20, previous: 0 },
      { feature: 'cmd:/talk', count: 15, previous: 32 },
      { feature: 'preview:x', count: 4, previous: 0 },
      { feature: 'btn:giveaway', count: 1, previous: 0 },
    ]);
    expect(stats.newFeatures.map((entry) => entry.feature)).toEqual([
      'auto_reply:keyword',
      'preview:x',
      'btn:giveaway',
    ]);
  });

  it('leaves ratios undefined without messages, users or previous users', () => {
    const stats = computeUsageStats({
      days: [D2],
      current: [row(D2, 'cmd:/talk', 'interaction', 3)],
      previous: [],
      currentMembers: [],
      previousMembers: [],
    });
    expect(stats.reach).toBeUndefined();
    expect(stats.share).toBeUndefined();
    expect(stats.retention).toBeUndefined();
    expect(stats.perUser).toBeUndefined();
    expect(stats.hasMembers).toBe(false);
    expect(stats.userIds).toEqual([]);
    expect(stats.change).toEqual({ kind: 'new' });
  });

  it('marks a guild with only broadcasts inactive', () => {
    const stats = computeUsageStats({
      days: [D2],
      current: [row(D2, 'feed:post:x', 'broadcast', 3)],
      previous: [],
      currentMembers: [],
      previousMembers: [],
    });
    expect(stats.inactive).toBe(true);
  });
});
