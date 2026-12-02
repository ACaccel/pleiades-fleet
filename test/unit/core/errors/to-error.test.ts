import { describe, expect, it } from 'vitest';

import { toError } from '../../../../src/core/errors';

describe('toError', () => {
  it('returns an Error instance unchanged', () => {
    const original = new TypeError('boom');
    expect(toError(original)).toBe(original);
  });

  it.each([
    ['a string', 'plain failure', 'plain failure'],
    ['a number', 42, '42'],
    ['undefined', undefined, 'undefined'],
    ['an object', { reason: 'x' }, '[object Object]'],
  ])('wraps %s in an Error carrying its string form', (_label, value, message) => {
    const result = toError(value);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe(message);
  });
});
