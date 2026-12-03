import { describe, expect, it } from 'vitest';
import { asGuildId } from '../../../src/core/ids';

describe('asGuildId', () => {
  it('returns the underlying string for valid input', () => {
    expect(asGuildId('123456789012345678')).toBe('123456789012345678');
  });

  it('rejects an empty string and non-string input', () => {
    for (const value of ['', 42, null, undefined]) {
      expect(() => asGuildId(value)).toThrow(TypeError);
    }
  });
});
