/**
 * The text of one subscription in the `/feed list` panel: what it follows,
 * where it goes, its filter and how far it has got.
 *
 * Pure: it takes a target and a translate function, so every case is
 * testable without an interaction. The filter labels come from the module
 * `/feed subscribe` also reports through, so both surfaces spell a filter
 * identically.
 */
import type { BoundTranslate } from '../../core/i18n';
import type { FeedSubscriptionDoc } from '../../persistence/schemas/feed-subscription.schema';
import { FEED_FILTER_SEPARATOR, describeFeedFilter } from '../feed-shared/filter-labels';
import { feedPlatformDisplayName } from '../feed-shared/platform-name';
import { formatFeedTarget } from '../feed-shared/target-label';
import type { FeedPanelTarget } from './session';

/** Source cursors describe inspected records; account cursors describe forwarded posts. */
const isSourceFeed = (platform: string): boolean => ['bahamut', 'youtube'].includes(platform);

/** Backticks would break out of the code span the line draws around a target. */
const plain = (value: string): string => value.replace(/[`\r\n]/g, ' ');

const progressText = (target: FeedPanelTarget, t: BoundTranslate): string => {
  if (target.lastSeenTimestamp === undefined)
    return t(
      isSourceFeed(target.platform) ? 'replies:feed.never_checked' : 'replies:feed.never_forwarded',
    );
  // Discord renders relative timestamps in each reader's locale.
  const relative = `<t:${String(target.lastSeenTimestamp)}:R>`;
  return isSourceFeed(target.platform)
    ? t('replies:feed.checked_through', { timestamp: relative })
    : relative;
};

/** Two lines: the followed account and its channel, then the filter and progress. */
export const formatSubscriptionLine = (target: FeedPanelTarget, t: BoundTranslate): string => {
  const annotations = [
    ...describeFeedFilter(target.filter, t, target.platform),
    progressText(target, t),
  ];
  return [
    `**${feedPlatformDisplayName(target.platform)}** \`${plain(formatFeedTarget(target.platform, target.account, t))}\` → <#${target.channelId}>`,
    `-# ${annotations.join(FEED_FILTER_SEPARATOR)}`,
  ].join('\n');
};

/** The fields of a stored subscription the list panel shows and acts on. */
export const toFeedPanelTarget = (doc: FeedSubscriptionDoc): FeedPanelTarget => ({
  id: doc._id.toString(),
  platform: doc.platform,
  account: doc.account,
  channelId: doc.channel_id,
  filter: doc.filter,
  ...(doc.last_seen_timestamp === undefined ? {} : { lastSeenTimestamp: doc.last_seen_timestamp }),
});
