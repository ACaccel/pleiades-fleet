import { formatPublishTime } from '../../application/announcement/publish-time';
import type { BoundTranslate } from '../../core/i18n';
import type { Announcement } from '../../persistence/repositories/announcement.repo';
import { failureText } from './failure-text';

export interface ViewClock {
  readonly timeZone: string;
  readonly now: number;
}

/** A one-line name for a post: its title, or the start of its body. */
export const postLabel = (
  announcement: Pick<Announcement, 'title' | 'body'>,
  maximum: number,
): string => {
  const text = (announcement.title ?? announcement.body).replace(/\s+/g, ' ').trim();
  return text.length > maximum ? `${text.slice(0, maximum - 1)}…` : text;
};

/** When the post went out, or when it is due. */
export const postTime = (announcement: Announcement, t: BoundTranslate, clock: ViewClock): string =>
  formatPublishTime(
    announcement.publishedAt ?? announcement.publishAt,
    clock.timeZone,
    t,
    clock.now,
  );

export const postDetails = (
  announcement: Announcement,
  t: BoundTranslate,
  clock: ViewClock,
): string => {
  const at = announcement.publishedAt ?? announcement.publishAt;
  const lines = [
    `### ${t(`replies:announce.status.${announcement.status}`)}${t('replies:announce.summary_separator')}${postLabel(announcement, 80)}`,
    t('replies:announce.card.channel', { channel: `<#${announcement.channelId}>` }),
    t('replies:announce.card.time', {
      time: postTime(announcement, t, clock),
      relative: `<t:${Math.floor(at / 1000)}:R>`,
    }),
    announcement.roleId === null
      ? t('replies:announce.card.no_role')
      : t('replies:announce.card.role', { role: `<@&${announcement.roleId}>` }),
    t('replies:announce.card.author', { user: `<@${announcement.authorId}>` }),
  ];
  if (announcement.failure)
    lines.push(
      t('replies:announce.card.failure', {
        reason: failureText(t, { failure: announcement.failure }, announcement),
      }),
    );
  if (announcement.status === 'missed') lines.push(t('replies:announce.card.missed'));
  return lines.join('\n');
};
