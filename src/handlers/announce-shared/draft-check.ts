import { checkAnnouncementTarget } from '../../application/announcement/access';
import { parsePublishTime } from '../../application/announcement/publish-time';
import { announcementsEnabledIn } from '../../application/announcement/service';
import type { AnnounceContext } from './context';
import { failureText } from './failure-text';
import { contentProblem } from './read-modal';
import type { AnnounceDraft } from './session';

export interface DraftCheck {
  /** Translated reasons the draft cannot be published yet; empty when it can. */
  readonly problems: readonly string[];
  /** `null` publishes now; `undefined` when the typed time is unusable. */
  readonly publishAt: number | null | undefined;
}

/**
 * Everything that would stop the draft: content, publish time, the feature
 * switch for the channel, and the bot's and publisher's channel access.
 */
export const checkDraft = async (
  context: AnnounceContext,
  draft: AnnounceDraft,
  now: number,
): Promise<DraftCheck> => {
  const { t } = context;
  const problems: string[] = [];
  const content = contentProblem(draft);
  if (content) problems.push(t(`replies:announce.problem.${content}`));
  const time = parsePublishTime(draft.publishTime, now, context.timeZone);
  if (time.kind === 'problem')
    problems.push(t(`replies:announce.problem.time_${time.problem}`, { zone: context.timeZone }));
  if (draft.channelId === null) problems.push(t('replies:announce.problem.no_channel'));
  else if (!announcementsEnabledIn(context.deps, context.guild, draft.channelId))
    problems.push(
      failureText(t, { failure: 'feature_disabled' }, { channelId: draft.channelId, roleId: null }),
    );
  else {
    const target = await checkAnnouncementTarget(context.guild, {
      channelId: draft.channelId,
      roleId: draft.roleId,
      hasImage: draft.image !== null,
      publisher: context.member,
    });
    if (!target.ok)
      problems.push(failureText(t, target, { channelId: draft.channelId, roleId: draft.roleId }));
  }
  return {
    problems,
    publishAt: time.kind === 'at' ? time.at : time.kind === 'now' ? null : undefined,
  };
};
