/**
 * Unit tests for the post-text limits: the character cut, the line cut, the
 * blank-line collapse both are counted after, and text left untouched.
 */
import { describe, expect, it } from 'vitest';

import {
  POST_TEXT_LIMIT,
  QUOTE_TEXT_LIMIT,
  clampPostText,
} from '../../../../src/infra/discord/post-text';

const limit = { maxChars: 10, maxLines: 3 };

describe('clampPostText', () => {
  it('returns text within both limits unchanged', () => {
    expect(clampPostText('one\ntwo\nthree', { maxChars: 20, maxLines: 3 })).toBe('one\ntwo\nthree');
    expect(clampPostText('0123456789', limit)).toBe('0123456789');
  });

  it('cuts at the character limit, ellipsis included', () => {
    expect(clampPostText('0123456789a', limit)).toBe('0123456...');
  });

  it('counts code points, so an emoji is never split', () => {
    const text = clampPostText('😀'.repeat(11), limit);
    expect(text).toBe(`${'😀'.repeat(7)}...`);
  });

  it('cuts at the line limit and keeps the ellipsis on the last line', () => {
    expect(clampPostText('a\nb\nc\nd', limit)).toBe('a\nb\nc...');
  });

  it('stays within the character limit when the line cut lands near it', () => {
    const text = clampPostText('abc\ndef\ngh\ni', limit);
    expect(text).toBe('abc\ndef...');
    expect(Array.from(text).length).toBeLessThanOrEqual(limit.maxChars);
  });

  it('collapses blank-line runs before counting lines', () => {
    expect(clampPostText('a\n\n\n \nb', limit)).toBe('a\n\nb');
    expect(clampPostText('a\n\n\nb\nc', limit)).toBe('a\n\nb...');
  });

  it('drops blank lines at either end and normalizes line endings', () => {
    expect(clampPostText('\n\r\na\r\nb\n\n', limit)).toBe('a\nb');
  });

  it('does not end a cut text with whitespace before the ellipsis', () => {
    expect(clampPostText('a\n\nb\nc', limit)).toBe('a\n\nb...');
    expect(clampPostText('abcdef   xyz', limit)).toBe('abcdef...');
  });

  it('returns an empty string for empty or blank text', () => {
    expect(clampPostText('', limit)).toBe('');
    expect(clampPostText(' \n\n ', limit)).toBe('');
  });

  it('holds the agreed limits', () => {
    expect(POST_TEXT_LIMIT).toEqual({ maxChars: 200, maxLines: 6 });
    expect(QUOTE_TEXT_LIMIT).toEqual({ maxChars: 100, maxLines: 3 });
  });
});
