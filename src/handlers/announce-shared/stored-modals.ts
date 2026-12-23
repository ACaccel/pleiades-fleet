import { ModalBuilder } from 'discord.js';
import { formatPublishTimeInput } from '../../application/announcement/publish-time';
import type { BoundTranslate } from '../../core/i18n';
import type { Announcement } from '../../persistence/repositories/announcement.repo';
import { announceId, type AnnounceOrigin } from './custom-id';
import { contentLabels, timeLabel } from './modals';

/**
 * Edit a stored post. A pending one may move channel and role; a published
 * one changes only its title and body, edited in place.
 */
export const buildStoredEditModal = (
  announcement: Announcement,
  origin: AnnounceOrigin,
  nonce: string,
  t: BoundTranslate,
): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(announceId('s_edit_submit', announcement.id, origin, nonce))
    .setTitle(t('replies:announce.modal.edit_title'))
    .setLabelComponents(
      ...contentLabels(announcement, t, { targets: announcement.status !== 'published' }),
    );

/** Move a pending post to a new time. */
export const buildTimeModal = (
  announcement: Announcement,
  origin: AnnounceOrigin,
  nonce: string,
  t: BoundTranslate,
  timeZone: string,
  now: number,
): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(announceId('s_time_submit', announcement.id, origin, nonce))
    .setTitle(t('replies:announce.modal.time_title'))
    .setLabelComponents(
      timeLabel(
        t,
        timeZone,
        announcement.publishAt > now
          ? formatPublishTimeInput(announcement.publishAt, timeZone)
          : '',
        true,
      ),
    );
