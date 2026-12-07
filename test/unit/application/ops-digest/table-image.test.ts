/** The weekly guild table draws a PNG sized to its rows. */
import { describe, expect, it } from 'vitest';

import { drawGuildTable } from '../../../../src/application/ops-digest/table-image';

const labels = {
  guild: 'Guild',
  bot: 'Bot',
  reach: '觸及',
  retention: '留存',
  uses: '互動',
  trend: '7 日趨勢',
  caption: '觸及＝使用 bot 的成員 ÷ 有發言的成員；留存＝上週的使用者本週再次使用的比例。',
  none: '—',
};

const row = (guild: string) => ({
  guild,
  bot: 'tomori',
  reach: 0.31,
  retention: undefined,
  uses: 87,
  change: '▲12%',
  direction: 'up' as const,
  daily: [3, 5, 0, 9, 12, 8, 10],
});

const height = (png: Buffer): number => png.readUInt32BE(20);

describe('drawGuildTable', () => {
  it('draws one row per guild', () => {
    const one = drawGuildTable([row('露露卡的小屋')], labels);
    const three = drawGuildTable(
      [
        row('A'),
        { ...row('B with a very long name that does not fit the column'), reach: undefined },
        row('C'),
      ],
      labels,
    );
    expect(one.subarray(1, 4).toString()).toBe('PNG');
    expect(height(three) - height(one)).toBe(80);
  });
});
