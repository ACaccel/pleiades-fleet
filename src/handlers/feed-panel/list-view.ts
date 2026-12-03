/**
 * The `/feed list` view: one section per subscription with a Remove button
 * beside it, a menu to edit one subscription's filter, and in-place paging.
 *
 * Eight subscriptions fill 24 components; the heading, menu, pager and
 * close button bring a page to 36 of the 40 a V2 message allows.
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
  pageControls,
  pageWindow,
  sectionWithButton,
  textBlock,
  type V2TopLevelComponent,
} from '../../infra/discord/v2';
import { feedPlatformDisplayName } from '../feed-shared/platform-name';
import { formatFeedTarget } from '../feed-shared/target-label';
import { feedPanelId, type FeedListDraft, type FeedPanelSession } from './session';
import { formatSubscriptionLine } from './subscription-line';

const FEED_LIST_PAGE_SIZE = 8;

const safeLabel = (value: string, maximum = 100): string =>
  value.replace(/[`\r\n]/g, ' ').slice(0, maximum);

export const renderFeedList = (
  session: FeedPanelSession,
  draft: FeedListDraft,
  t: BoundTranslate,
): V2TopLevelComponent[] => {
  const window = pageWindow(draft.targets, draft.page, FEED_LIST_PAGE_SIZE);
  const heading = [
    `## ${t('replies:feed.list_header', { total: draft.targets.length })}`,
    ...(draft.notice === undefined ? [] : [draft.notice]),
  ];
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(...heading))
    .addSeparatorComponents(divider());
  for (const target of window.items)
    container.addSectionComponents(
      sectionWithButton(
        formatSubscriptionLine(target, t),
        actionButton(
          feedPanelId(session.id, 'remove', target.id),
          t('replies:feed.panel.remove'),
          ButtonStyle.Danger,
        ),
      ),
    );
  if (window.items.length > 0)
    container.addSeparatorComponents(divider()).addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(feedPanelId(session.id, 'target'))
          .setPlaceholder(t('replies:feed.panel.choose_target'))
          .addOptions(
            window.items.map((target) => ({
              label: safeLabel(
                `${feedPlatformDisplayName(target.platform)} ${formatFeedTarget(target.platform, target.account, t)}`,
              ),
              description: safeLabel(
                t('replies:feed.panel.destination', { channel: target.channelId }),
              ),
              value: target.id,
            })),
          ),
      ),
    );
  const pager = pageControls({
    page: window.page,
    pageCount: window.pageCount,
    customId: (target) => feedPanelId(session.id, 'page', String(target)),
    previousLabel: t('replies:feed.panel.previous'),
    nextLabel: t('replies:feed.panel.next'),
  });
  if (pager) container.addActionRowComponents(pager);
  container.addActionRowComponents(
    buttonRow(actionButton(feedPanelId(session.id, 'cancel'), t('replies:feed.panel.close'))),
  );
  return [container];
};
