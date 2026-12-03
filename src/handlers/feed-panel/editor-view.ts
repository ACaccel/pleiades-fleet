/**
 * The subscription editor: the target accounts and channel, the filter in
 * words with the keyword edit beside it, the media menu where the platform
 * has one, and Save / Cancel. Nothing is written before Save.
 */
import {
  ActionRowBuilder,
  ButtonStyle,
  ContainerBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  actionButton,
  buttonRow,
  divider,
  joinWithinLimit,
  sectionWithButton,
  textBlock,
  type V2TopLevelComponent,
} from '../../infra/discord/v2';
import { feedFilterCapabilities } from '../../infra/social-feed/filter-capabilities';
import { FEED_MEDIA_FILTERS } from '../../persistence/schemas/feed-subscription.schema';
import { formatFeedFilter } from '../feed-shared/filter-labels';
import { feedPlatformDisplayName } from '../feed-shared/platform-name';
import { formatFeedTarget } from '../feed-shared/target-label';
import { feedPanelId, type FeedPanelSession } from './session';

/** Room for the account list; the rest of the 4000 characters is notices and the filter. */
const ACCOUNTS_MAX = 1500;

const safeLabel = (value: string, maximum = 100): string =>
  value.replace(/[`\r\n]/g, ' ').slice(0, maximum);

export const renderFeedEditor = (
  session: FeedPanelSession,
  draft: Extract<FeedPanelSession['draft'], { kind: 'filter' }>,
  t: BoundTranslate,
): V2TopLevelComponent[] => {
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        `## ${t('replies:feed.panel.title', {
          platform: feedPlatformDisplayName(draft.platformId),
          channel: `<#${draft.channelId}>`,
        })}`,
        joinWithinLimit(
          draft.accounts.map(
            (account) => `\`${safeLabel(formatFeedTarget(draft.platformId, account, t))}\``,
          ),
          {
            maxLength: ACCOUNTS_MAX,
            separator: ', ',
            more: (count) => t('replies:feed.panel.accounts_more', { count }),
          },
        ),
      ),
    )
    .addSeparatorComponents(divider())
    .addSectionComponents(
      sectionWithButton(
        formatFeedFilter(draft.filter, t, draft.platformId),
        actionButton(feedPanelId(session.id, 'keyword'), t('replies:feed.panel.keyword')),
      ),
    );
  if (feedFilterCapabilities(draft.platformId).media)
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(feedPanelId(session.id, 'media'))
          .setPlaceholder(t('replies:feed.panel.media'))
          .addOptions(
            FEED_MEDIA_FILTERS.map((value) => ({
              label: t(`replies:feed.filter_media.${value}`),
              value,
              default: draft.filter.media === value,
            })),
          ),
      ),
    );
  container
    .addTextDisplayComponents(
      textBlock(
        `-# ${t('replies:feed.panel.save_notice')}`,
        ...(draft.accounts.length > 1 ? [`-# ${t('replies:feed.panel.batch_notice')}`] : []),
      ),
    )
    .addActionRowComponents(
      buttonRow(
        actionButton(
          feedPanelId(session.id, 'save'),
          t('replies:feed.panel.save'),
          ButtonStyle.Success,
        ),
        actionButton(feedPanelId(session.id, 'cancel'), t('replies:feed.panel.cancel')),
      ),
    );
  return [container];
};
