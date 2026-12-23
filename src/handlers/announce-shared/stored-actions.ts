import type { BaseBot } from '@bot';
import {
  cancelAnnouncement,
  deletePublishedAnnouncement,
  editAnnouncement,
  isPending,
  publishPendingNow,
  rescheduleAnnouncement,
} from '../../application/announcement/manage';
import { parsePublishTime } from '../../application/announcement/publish-time';
import { announcementsEnabledIn, repoFor } from '../../application/announcement/service';
import { unwrap } from '../../core/result';
import type { Announcement } from '../../persistence/repositories/announcement.repo';
import { renderDeleteConfirm } from './card-view';
import {
  announceContext,
  type AnnounceComponentInteraction,
  type AnnounceContext,
} from './context';
import type { AnnounceId } from './custom-id';
import { failureText } from './failure-text';
import { buildStoredEditModal, buildTimeModal } from './stored-modals';
import { contentProblem, readContent } from './read-modal';
import { rerender } from './rerender';
import { AnnounceNotice } from './session';
import { storedNonces, type StoredNonces } from './stored-nonces';

const notice = (context: AnnounceContext, key: string, params?: Record<string, string>): string =>
  context.t(`replies:announce.notice.${key}`, params);

const submitEdit = async (
  interaction: AnnounceComponentInteraction,
  context: AnnounceContext,
  post: Announcement,
): Promise<string> => {
  if (!interaction.isModalSubmit()) throw new AnnounceNotice('replies:announce.invalid');
  const input = readContent(interaction.fields, post.status !== 'published');
  const problem = contentProblem(input);
  if (problem) return context.t(`replies:announce.problem.${problem}`);
  if (input.channelId === null) return context.t('replies:announce.problem.no_channel');
  const channelId = input.channelId ?? post.channelId;
  if (
    post.status !== 'published' &&
    !announcementsEnabledIn(context.deps, context.guild, channelId)
  )
    return failureText(context.t, { failure: 'feature_disabled' }, { channelId, roleId: null });
  const outcome = await editAnnouncement(
    context.deps,
    post,
    {
      title: input.title,
      body: input.body,
      ...(input.channelId === undefined ? {} : { channelId }),
      ...(input.roleId === undefined ? {} : { roleId: input.roleId }),
    },
    context.member,
  );
  if (outcome.status === 'edited') return notice(context, 'edited');
  if (outcome.status === 'conflict') return notice(context, 'conflict');
  return failureText(context.t, outcome.check, {
    channelId,
    roleId: input.roleId === undefined ? post.roleId : input.roleId,
  });
};

/** Run one action on a stored post and return the notice to show with its view. */
const act = async (
  interaction: AnnounceComponentInteraction,
  context: AnnounceContext,
  id: AnnounceId,
  post: Announcement,
  nonces: StoredNonces,
): Promise<string> => {
  const { deps, guild, member, t } = context;
  if (id.action === 's_edit_submit' || id.action === 's_time_submit') {
    const action = id.action === 's_edit_submit' ? 's_edit' : 's_time';
    const revision = nonces.consume(id.nonce, context.actor, post.id, action);
    if (revision !== post.revision) return notice(context, 'conflict');
  }
  if (id.action === 's_edit_submit') return submitEdit(interaction, context, post);
  if (id.action === 's_time_submit' && interaction.isModalSubmit()) {
    const time = parsePublishTime(
      interaction.fields.getTextInputValue('time'),
      Date.now(),
      context.timeZone,
    );
    if (time.kind !== 'at')
      return t(`replies:announce.problem.time_${time.kind === 'now' ? 'invalid' : time.problem}`, {
        zone: context.timeZone,
      });
    const moved = await rescheduleAnnouncement(deps, guild.id, post.id, time.at);
    return notice(context, moved ? 'rescheduled' : 'not_pending');
  }
  if (id.action === 's_now') {
    const outcome = await publishPendingNow(deps, guild.id, post.id, member.id);
    if (outcome.status === 'published') return notice(context, 'published');
    if (outcome.status === 'not_pending') return notice(context, 'not_pending');
    return failureText(t, outcome, post);
  }
  if (id.action === 's_del_yes') {
    const done = isPending(post)
      ? await cancelAnnouncement(deps, guild.id, post.id)
      : await deletePublishedAnnouncement(deps, post);
    return notice(context, done ? (isPending(post) ? 'cancelled' : 'deleted') : 'not_pending');
  }
  return '';
};

/** Buttons and forms on a stored post's card, from a confirmation or `/announce manage`. */
export const handleStoredInteraction = async (
  interaction: AnnounceComponentInteraction,
  bot: BaseBot,
  id: AnnounceId,
): Promise<void> => {
  const opensModal = interaction.isButton() && (id.action === 's_edit' || id.action === 's_time');
  if (!opensModal) await interaction.deferUpdate();
  const context = await announceContext(interaction, bot, { fresh: !opensModal });
  const post = unwrap(await repoFor(context.deps, context.guild.id).find(bot.clientId, id.target));
  if (!post) throw new AnnounceNotice('replies:announce.notice.gone');
  const now = Date.now();
  if (opensModal) {
    const editable =
      id.action === 's_edit' ? isPending(post) || post.status === 'published' : isPending(post);
    if (!editable) throw new AnnounceNotice('replies:announce.notice.not_pending');
    const nonce = storedNonces(bot).issue(context.actor, post.id, id.action, post.revision);
    await interaction.showModal(
      id.action === 's_edit'
        ? buildStoredEditModal(post, id.origin, nonce, context.t)
        : buildTimeModal(post, id.origin, nonce, context.t, context.timeZone, now),
    );
    return;
  }
  if (id.action === 's_del') {
    await interaction.editReply(
      renderDeleteConfirm(post, id.origin, context.t, { timeZone: context.timeZone, now }),
    );
    return;
  }
  const message = await act(interaction, context, id, post, storedNonces(bot));
  await rerender(interaction, context, id.origin, post.id, message || undefined);
};
