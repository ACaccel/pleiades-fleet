import { describe, expect, it } from 'vitest';
import { rollDice } from '../../../src/plugins/auto-reply';
import type { BoundTranslate } from '../../../src/core/i18n';

const t: BoundTranslate = (key, params) =>
  params === undefined ? key : `${key}|${JSON.stringify(params)}`;
const OUT_OF_RANGE = 'replies:auto_reply.dice_out_of_range|{"maxCount":100,"maxSides":"2^30"}';

describe('AutoReplyPlugin.rollDice', () => {
  it('returns null when the input is not a dice expression', () => {
    expect(rollDice('hello', t)).toBeNull();
    expect(rollDice('2d', t)).toBeNull();
    expect(rollDice('d6', t)).toBeNull();
  });

  it('rolls each dice and reports them with the count/sides header', () => {
    const result = rollDice('3d6', t);
    expect(result).toMatch(/^🎲 3d6: \[\d+, \d+, \d+\]$/);
  });

  it('accepts the inclusive bounds the message states', () => {
    expect(rollDice('100d1', t)).toMatch(/^🎲 100d1: /);
    expect(rollDice(`1d${(2 ** 30).toString()}`, t)).toMatch(/^🎲 1d1073741824: \[\d+\]$/);
  });

  it('answers ranges outside the bounds with the translated limits', () => {
    expect(rollDice('0d6', t)).toBe(OUT_OF_RANGE);
    expect(rollDice('101d6', t)).toBe(OUT_OF_RANGE);
    expect(rollDice('1d0', t)).toBe(OUT_OF_RANGE);
    expect(rollDice(`1d${(2 ** 30 + 1).toString()}`, t)).toBe(OUT_OF_RANGE);
  });

  it('produces rolls within the requested side count', () => {
    for (let i = 0; i < 50; i += 1) {
      const result = rollDice('5d20', t);
      expect(result).not.toBeNull();
      const rolls = (result as string)
        .match(/\[(.*)\]/)?.[1]
        ?.split(', ')
        .map((n) => Number.parseInt(n, 10));
      expect(rolls).toHaveLength(5);
      for (const n of rolls as number[]) {
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(20);
      }
    }
  });
});
