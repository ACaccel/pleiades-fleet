/**
 * One row of the `/feed list` panel: the followed account and its channel,
 * then the filter and how far the subscription has got.
 *
 * Which words a filter gets is `feed-shared/filter-labels.ts`'s decision and is
 * covered by its own suite; what is asserted here is that the line carries
 * them, in place.
 */
import { describe, expect, it } from 'vitest';

import { FEED_FILTER_SEPARATOR } from '../../../../../src/handlers/feed-shared/filter-labels';
import type { FeedPanelTarget } from '../../../../../src/handlers/feed-shared/panel/session';
import { formatSubscriptionLine } from '../../../../../src/handlers/feed-shared/panel/subscription-line';

/** Echoes the key, so an assertion names the catalog entry it expects. */
const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`;

const target = (overrides: Partial<FeedPanelTarget> = {}): FeedPanelTarget => ({
  id: 'id-1',
  platform: 'fake',
  account: 'someone',
  channelId: 'chan-a',
  filter: { media: 'media_only' },
  ...overrides,
});

describe('formatSubscriptionLine', () => {
  it('names the platform, the account and the destination channel', () => {
    const [head] = formatSubscriptionLine(target(), t).split('\n');

    expect(head).toBe('**fake** `@someone` → <#chan-a>');
  });

  it('identifies forum boards and threads without an account prefix', () => {
    const board = formatSubscriptionLine(
      target({ platform: 'bahamut', account: 'board:12345', filter: { media: 'any' } }),
      t,
    );
    const thread = formatSubscriptionLine(
      target({ platform: 'bahamut', account: '12345/42', filter: { media: 'any' } }),
      t,
    );

    expect(board).toContain('replies:feed.target_board');
    expect(thread).toContain('replies:feed.target_thread');
    expect(board).not.toContain('@board:');
    expect(thread).not.toContain('@12345/42');
  });

  it('describes cursor progress for source feeds', () => {
    const checked = formatSubscriptionLine(
      target({ platform: 'bahamut', account: 'board:1', lastSeenTimestamp: 100 }),
      t,
    );
    const fresh = formatSubscriptionLine(target({ platform: 'youtube', account: 'UC1' }), t);

    expect(checked).toContain('replies:feed.checked_through:{"timestamp":"<t:100:R>"}');
    expect(fresh).toContain('replies:feed.never_checked');
  });

  it('carries the shared filter labels ahead of the forwarding time', () => {
    const line =
      formatSubscriptionLine(
        target({ filter: { media: 'photo_only', keyword: 'live' }, lastSeenTimestamp: 1 }),
        t,
      ).split('\n')[1] ?? '';

    expect(line).toContain(
      `replies:feed.filter_media.photo_only${FEED_FILTER_SEPARATOR}replies:feed.filter_keyword:{"keyword":"live"}`,
    );
    expect(line.indexOf('replies:feed.filter_media')).toBeLessThan(line.indexOf('<t:1:R>'));
  });

  it('renders the last forwarded time as a Discord relative timestamp', () => {
    const line = formatSubscriptionLine(target({ lastSeenTimestamp: 1_700_000_500 }), t);

    expect(line).toContain('<t:1700000500:R>');
    expect(line).not.toContain('replies:feed.never_forwarded');
  });

  it('says so when a subscription has never forwarded anything', () => {
    expect(formatSubscriptionLine(target(), t)).toContain('replies:feed.never_forwarded');
  });

  it('keeps a hostile account from breaking out of its code span', () => {
    const line = formatSubscriptionLine(target({ account: 'a`b\nc' }), t);

    expect(line.split('\n')[0]).toBe('**fake** `@a b c` → <#chan-a>');
  });
});
