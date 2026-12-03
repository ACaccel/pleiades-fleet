/** The `/traffic` image descriptions: headline with its peak, and the top ranking entries. */
import { describe, expect, it } from 'vitest';

import {
  altRankingOf,
  clipAlt,
  rankingAlt,
  summaryAlt,
} from '../../../../src/handlers/commands/traffic/shared/alt-text';

const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : `${key}${JSON.stringify(params)}`;

describe('traffic alt text', () => {
  it('names the total and the peak bucket of the trend', () => {
    expect(
      summaryAlt(
        t,
        'Last 7 days',
        { label: 'Messages', value: '1,234' },
        {
          current: [3, 812, 40],
          xLabels: ['11/19', '11/20', '11/21'],
        },
      ),
    ).toBe(
      'replies:traffic.alt.headline{"metric":"Messages","range":"Last 7 days","total":"1,234","peak":"11/20","peakCount":"812"}',
    );
  });

  it('leaves out the peak of an empty trend', () => {
    expect(
      summaryAlt(
        t,
        'Last 7 days',
        { label: 'Messages', value: '0' },
        {
          current: [0, 0],
          xLabels: ['a', 'b'],
        },
      ),
    ).toBe(
      'replies:traffic.alt.headline_flat{"metric":"Messages","range":"Last 7 days","total":"0"}',
    );
  });

  it('names the top three of each ranking and sums split bars', () => {
    const members = altRankingOf({
      title: 'Members',
      rows: [
        { name: 'Ann', value: 1200 },
        { name: 'Bo', value: 9 },
        { name: 'Cy', value: 5 },
        { name: 'Di', value: 1 },
      ],
    });
    const partners = altRankingOf({ title: 'Partners', rows: [{ name: 'Ed', segments: [2, 3] }] });
    expect(rankingAlt(t, [members, partners, { title: 'Channels', rows: [] }])).toBe(
      [
        'replies:traffic.alt.ranking{"title":"Members","entries":"Ann (1,200), Bo (9), Cy (5)"}',
        'replies:traffic.alt.ranking{"title":"Partners","entries":"Ed (5)"}',
        'replies:traffic.alt.ranking{"title":"Channels","entries":"replies:traffic.alt.none"}',
      ].join(' '),
    );
  });

  it('clips to Discord’s 1024-character limit', () => {
    expect(clipAlt('a'.repeat(1024))).toHaveLength(1024);
    expect(clipAlt('a'.repeat(1100))).toBe(`${'a'.repeat(1023)}…`);
  });
});
