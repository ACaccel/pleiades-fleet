/**
 * Length limits for upstream post text shown in a social card, so one long
 * post cannot push a channel's conversation off screen.
 *
 * A text is cut at whichever limit it reaches first: a count of Unicode code
 * points, which catches a long paragraph, or a count of lines, which catches
 * a post of many short lines. Runs of blank lines are collapsed to one before
 * counting, since a blank line takes as much height as a line of text.
 */

export interface PostTextLimit {
  /** Unicode code points, including the ellipsis of a cut text. */
  readonly maxChars: number;
  readonly maxLines: number;
}

/** The body of a post or card. */
export const POST_TEXT_LIMIT: PostTextLimit = { maxChars: 200, maxLines: 6 };
/** A quoted post, which only gives context to the post quoting it. */
export const QUOTE_TEXT_LIMIT: PostTextLimit = { maxChars: 100, maxLines: 3 };

const ELLIPSIS = '...';

/** `text` with blank-line runs collapsed and no blank line at either end. */
const collapseBlankLines = (text: string): string[] => {
  const lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const blank = line.trim().length === 0;
    if (blank && (lines.length === 0 || lines.at(-1) === '')) continue;
    lines.push(blank ? '' : line);
  }
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/**
 * Fit `text` within `limit`, ending a cut text with an ellipsis that stays on
 * its last line. Code points are counted rather than UTF-16 units so an emoji
 * is never split.
 */
export const clampPostText = (text: string, limit: PostTextLimit): string => {
  const lines = collapseBlankLines(text);
  const body = lines.slice(0, limit.maxLines).join('\n').trimEnd();
  const characters = Array.from(body);
  if (lines.length <= limit.maxLines && characters.length <= limit.maxChars) return body;
  const room = Math.max(limit.maxChars - ELLIPSIS.length, 0);
  return `${characters.slice(0, room).join('').trimEnd()}${ELLIPSIS}`;
};
