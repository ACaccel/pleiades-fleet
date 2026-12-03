import { describe, expect, it } from 'vitest';
import {
  customIdPrefix,
  decodeId,
  encodeId,
  MAX_CUSTOM_ID_LENGTH,
} from '../../../../src/infra/discord/custom-id';

describe('custom ID codec', () => {
  it('joins the prefix and parts with the separator', () => {
    expect(encodeId('toggle_role', '123456789012345678')).toBe('toggle_role|123456789012345678');
    expect(encodeId('activity', 'page', 2)).toBe('activity|page|2');
    expect(encodeId('giveaway_create')).toBe('giveaway_create');
  });

  it('refuses a part containing the separator', () => {
    expect(() => encodeId('ai_settings', 'open|ai')).toThrow(TypeError);
  });

  it('refuses an ID Discord would reject for length', () => {
    expect(encodeId('p', 'x'.repeat(MAX_CUSTOM_ID_LENGTH - 2))).toHaveLength(MAX_CUSTOM_ID_LENGTH);
    expect(() => encodeId('p', 'x'.repeat(MAX_CUSTOM_ID_LENGTH - 1))).toThrow(RangeError);
  });

  it('decodes exactly the parts it encoded', () => {
    const id = encodeId('thread_list', '1', '2', 3);
    expect(decodeId(id, 'thread_list', 3)).toEqual(['1', '2', '3']);
    expect(decodeId('activity_create', 'activity_create', 0)).toEqual([]);
  });

  it.each([
    ['another prefix', 'toggle_rolex|1', 'toggle_role', 1],
    ['too few parts', 'activity', 'activity', 1],
    ['too many parts', 'activity|page|1', 'activity', 1],
    ['an over-long ID', `p|${'x'.repeat(MAX_CUSTOM_ID_LENGTH)}`, 'p', 1],
  ] as const)('refuses %s', (_label, raw, prefix, arity) => {
    expect(decodeId(raw, prefix, arity)).toBeUndefined();
  });

  it('reads the routing prefix of any ID', () => {
    expect(customIdPrefix('roll_call|close')).toBe('roll_call');
    expect(customIdPrefix('help_category')).toBe('help_category');
    expect(customIdPrefix('')).toBe('');
  });
});
