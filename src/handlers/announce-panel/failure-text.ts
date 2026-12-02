import type { AnnouncementPermission } from '../../application/announcement/access';
import type { BoundTranslate } from '../../core/i18n';
import type { AnnouncementFailure } from '../../persistence/repositories/announcement.repo';

export interface FailureDetail {
  readonly failure: AnnouncementFailure;
  readonly missing?: readonly AnnouncementPermission[];
  readonly subject?: 'bot' | 'publisher';
}

/** Why a post cannot go out, naming the channel, role and missing permissions. */
export const failureText = (
  t: BoundTranslate,
  detail: FailureDetail,
  target: { readonly channelId: string; readonly roleId: string | null },
): string => {
  const key =
    detail.failure === 'role_not_mentionable'
      ? `role_not_mentionable_${detail.subject ?? 'bot'}`
      : detail.failure;
  return t(`replies:announce.failure.${key}`, {
    channel: `<#${target.channelId}>`,
    role: target.roleId === null ? '' : `<@&${target.roleId}>`,
    permissions: (detail.missing ?? [])
      .map((name) => t(`replies:announce.permission.${name}`))
      .join(t('replies:announce.list_separator')),
  });
};
