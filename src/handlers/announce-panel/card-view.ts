import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from 'discord.js';
import { isPending } from '../../application/announcement/manage';
import { announcementUrl } from '../../application/announcement/service';
import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import type {
  Announcement,
  AnnouncementStatus,
} from '../../persistence/repositories/announcement.repo';
import { announceId, type AnnounceOrigin } from './custom-id';
import { postDetails, type ViewClock } from './post-details';
import { divider, panelPayload, textBlock, type PanelPayload } from './preview-view';

const STATUS_COLORS: Readonly<Record<AnnouncementStatus, number>> = {
  scheduled: EMBED_COLORS.info,
  publishing: EMBED_COLORS.info,
  published: EMBED_COLORS.success,
  failed: EMBED_COLORS.error,
  missed: EMBED_COLORS.warning,
  cancelled: EMBED_COLORS.neutral,
  deleted: EMBED_COLORS.neutral,
};

const button = (
  id: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
): ButtonBuilder => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

/** The controls a post's status allows; none once it is cancelled or deleted. */
const postButtons = (
  announcement: Announcement,
  origin: AnnounceOrigin,
  t: BoundTranslate,
): ActionRowBuilder<ButtonBuilder> | undefined => {
  const id = (action: Parameters<typeof announceId>[0]): string =>
    announceId(action, announcement.id, origin);
  if (announcement.status === 'published')
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setURL(announcementUrl(announcement))
        .setLabel(t('replies:announce.button.open')),
      button(id('s_edit'), t('replies:announce.button.edit_stored')),
      button(id('s_del'), t('replies:announce.button.delete'), ButtonStyle.Danger),
    );
  if (!isPending(announcement)) return undefined;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    button(id('s_edit'), t('replies:announce.button.edit_stored')),
    button(id('s_time'), t('replies:announce.button.reschedule')),
    button(id('s_now'), t('replies:announce.button.publish_now'), ButtonStyle.Success),
    button(id('s_del'), t('replies:announce.button.cancel_schedule'), ButtonStyle.Danger),
  );
};

/** A post's status, details and controls in one card, with an optional notice on top. */
export const buildPostContainer = (
  announcement: Announcement,
  origin: AnnounceOrigin,
  t: BoundTranslate,
  clock: ViewClock,
  notice?: string,
): ContainerBuilder => {
  const card = new ContainerBuilder().setAccentColor(STATUS_COLORS[announcement.status]);
  if (notice) card.addTextDisplayComponents(textBlock(notice)).addSeparatorComponents(divider());
  card.addTextDisplayComponents(textBlock(postDetails(announcement, t, clock)));
  const row = postButtons(announcement, origin, t);
  if (row) card.addActionRowComponents(row);
  return card;
};

export const renderPostCard = (
  announcement: Announcement,
  t: BoundTranslate,
  clock: ViewClock,
  notice?: string,
): PanelPayload =>
  panelPayload([buildPostContainer(announcement, { kind: 'card' }, t, clock, notice)]);

/** Ask before deleting a published post or cancelling a pending one. */
export const renderDeleteConfirm = (
  announcement: Announcement,
  origin: AnnounceOrigin,
  t: BoundTranslate,
  clock: ViewClock,
): PanelPayload => {
  const published = announcement.status === 'published';
  return panelPayload([
    new ContainerBuilder()
      .setAccentColor(EMBED_COLORS.warning)
      .addTextDisplayComponents(
        textBlock(t(`replies:announce.confirm.${published ? 'delete' : 'cancel'}`)),
        textBlock(postDetails(announcement, t, clock)),
      )
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          button(
            announceId('s_del_yes', announcement.id, origin),
            t(`replies:announce.button.${published ? 'confirm_delete' : 'confirm_cancel'}`),
            ButtonStyle.Danger,
          ),
          button(
            announceId('s_del_no', announcement.id, origin),
            t('replies:announce.button.back'),
          ),
        ),
      ),
  ]);
};
