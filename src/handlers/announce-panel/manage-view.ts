import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { fitsMessageLimits, type TopLevelComponent } from '../../application/announcement/render';
import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import type { Announcement } from '../../persistence/repositories/announcement.repo';
import { buildPostContainer } from './card-view';
import { postLabel, postTime, type ViewClock } from './post-details';
import { announceId } from './custom-id';
import { divider, panelPayload, textBlock, type PanelPayload } from './preview-view';

/** Ten posts a page keeps the list and the selected card within Discord's 4000 characters. */
const MANAGE_PAGE_SIZE = 10;

const pageCount = (total: number): number => Math.max(1, Math.ceil(total / MANAGE_PAGE_SIZE));

const clampPage = (page: number, total: number): number =>
  Math.min(Math.max(0, page), pageCount(total) - 1);

const line = (
  post: Announcement,
  index: number,
  t: BoundTranslate,
  clock: ViewClock,
  selected: boolean,
): string => {
  const text = t('replies:announce.manage.line', {
    index: index + 1,
    status: t(`replies:announce.status.${post.status}`),
    time: postTime(post, t, clock),
    channel: `<#${post.channelId}>`,
    title: postLabel(post, 60).replace(/[*_`~|]/g, ' '),
    author: `<@${post.authorId}>`,
  });
  return selected ? `**${text}**` : text;
};

const listContainer = (
  posts: readonly Announcement[],
  page: number,
  selectedId: string | undefined,
  t: BoundTranslate,
  clock: ViewClock,
  notice: string | undefined,
): ContainerBuilder => {
  const pages = pageCount(posts.length);
  const start = page * MANAGE_PAGE_SIZE;
  const shown = posts.slice(start, start + MANAGE_PAGE_SIZE);
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        [
          t('replies:announce.manage.title'),
          `-# ${t('replies:announce.manage.subtitle', { page: page + 1, pages, total: posts.length })}`,
          ...(notice ? [notice] : []),
        ].join('\n'),
      ),
    );
  if (shown.length === 0)
    return container.addTextDisplayComponents(textBlock(t('replies:announce.manage.empty')));
  container
    .addTextDisplayComponents(
      textBlock(
        shown
          .map((post, offset) => line(post, start + offset, t, clock, post.id === selectedId))
          .join('\n'),
      ),
    )
    .addSeparatorComponents(divider())
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(announceId('m_pick', String(page)))
          .setPlaceholder(t('replies:announce.manage.pick'))
          .addOptions(
            shown.map((post, offset) => ({
              label: `${start + offset + 1}. ${postLabel(post, 90)}`,
              description:
                `${t(`replies:announce.status.${post.status}`)}${t('replies:announce.summary_separator')}${postTime(post, t, clock)}`.slice(
                  0,
                  100,
                ),
              value: post.id,
              default: post.id === selectedId,
            })),
          ),
      ),
    );
  if (pages > 1)
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(announceId('m_page', String(page - 1)))
          .setLabel(t('replies:announce.button.previous'))
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page === 0),
        new ButtonBuilder()
          .setCustomId(announceId('m_page', String(page + 1)))
          .setLabel(t('replies:announce.button.next'))
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= pages - 1),
      ),
    );
  return container;
};

/**
 * Scheduled and unpublished posts and those published in the last 30
 * days, ten a page, with the selected post's card and controls below.
 */
export const renderManage = (
  posts: readonly Announcement[],
  requestedPage: number,
  selectedId: string | undefined,
  t: BoundTranslate,
  clock: ViewClock,
  notice?: string,
): PanelPayload => {
  const page = clampPage(requestedPage, posts.length);
  const selected = posts.find((post) => post.id === selectedId);
  const components: TopLevelComponent[] = [
    listContainer(posts, page, selected?.id, t, clock, notice),
  ];
  if (selected) components.push(buildPostContainer(selected, { kind: 'manage', page }, t, clock));
  // A post card that would push the message past Discord's limits is left out.
  return panelPayload(fitsMessageLimits(components) ? components : components.slice(0, 1));
};
