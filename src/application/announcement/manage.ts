/**
 * Staff actions on stored announcements: edit, reschedule, publish now,
 * cancel and delete. Each re-reads the post and changes it conditionally,
 * so a stale panel cannot undo a newer change.
 */
import type { GuildMember } from 'discord.js';

import { bindTranslator } from '../../core/i18n';
import { logError } from '../../core/logger';
import { JobManager } from '../../core/scheduling';
import { unwrap } from '../../core/result';
import type {
  Announcement,
  AnnouncementPatch,
  AnnouncementStatus,
} from '../../persistence/repositories/announcement.repo';
import { isUnknownChannelError, isUnknownMessageError } from '../../infra/discord/unknown-resource';
import { checkAnnouncementTarget, type TargetCheck } from './access';
import { nowOf, type AnnouncementDeps } from './deps';
import { buildAnnouncementLine, buildAnnouncementMessage, lineSummaryOf } from './render';
import {
  announcementJobKey,
  publishAnnouncement,
  repoFor,
  scheduleAnnouncement,
  type PublishOutcome,
} from './service';

/** Published posts listed in `/announce manage` go back this far. */
export const MANAGE_PUBLISHED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const PENDING_STATUSES: readonly AnnouncementStatus[] = ['scheduled', 'failed', 'missed'];

export const isPending = (announcement: Pick<Announcement, 'status'>): boolean =>
  PENDING_STATUSES.includes(announcement.status);

export type EditOutcome =
  | { readonly status: 'edited'; readonly announcement: Announcement }
  | { readonly status: 'conflict' }
  | { readonly status: 'refused'; readonly check: Exclude<TargetCheck, { ok: true }> };

/** The post's channel or message was deleted, so there is nothing left to edit or remove. */
const isGone = (error: unknown): boolean =>
  isUnknownChannelError(error) || isUnknownMessageError(error);

const rank = (announcement: Announcement): number => (announcement.status === 'published' ? 1 : 0);

/** Posts needing attention first by publish time, then recent publications newest first. */
export const listManageable = async (
  deps: AnnouncementDeps,
  guildId: string,
): Promise<readonly Announcement[]> => {
  const now = nowOf(deps);
  const posts = unwrap(
    await repoFor(deps, guildId).listForManage(deps.botId, now - MANAGE_PUBLISHED_WINDOW_MS),
  );
  return [...posts].sort((left, right) =>
    rank(left) !== rank(right)
      ? rank(left) - rank(right)
      : rank(left) === 0
        ? left.publishAt - right.publishAt
        : (right.publishedAt ?? 0) - (left.publishedAt ?? 0),
  );
};

/**
 * Edit a post's content. A pending post may also move channel or role;
 * a published one is edited in place, keeping its channel, role and image.
 */
export const editAnnouncement = async (
  deps: AnnouncementDeps,
  current: Announcement,
  patch: AnnouncementPatch,
  editor: GuildMember,
): Promise<EditOutcome> => {
  const repo = repoFor(deps, current.guildId);
  const published = current.status === 'published';
  const check = await checkAnnouncementTarget(editor.guild, {
    channelId: published ? current.channelId : (patch.channelId ?? current.channelId),
    roleId: published ? null : patch.roleId === undefined ? current.roleId : patch.roleId,
    hasImage: !published && current.image !== null,
    publisher: editor,
  });
  if (!check.ok) return { status: 'refused', check };
  if (published) {
    if (current.messageId === null) return { status: 'conflict' };
    const view = {
      ...current,
      title: patch.title === undefined ? current.title : patch.title,
      body: patch.body ?? current.body,
    };
    const t = bindTranslator(deps.translator);
    // Editing by ID without an `attachments` field keeps the uploaded image and
    // needs no Read Message History, which fetching the message would.
    await check.channel.messages.edit(
      current.messageId,
      buildAnnouncementMessage(
        { ...view, imageUrl: current.image ? `attachment://${current.image.name}` : null },
        t,
      ),
    );
    // Editing never notifies, so the line only keeps its text in step with the title.
    const newLine = buildAnnouncementLine(view, t);
    if (
      current.lineMessageId !== undefined &&
      newLine &&
      lineSummaryOf(view) !== lineSummaryOf(current)
    )
      try {
        await check.channel.messages.edit(current.lineMessageId, newLine);
      } catch (error: unknown) {
        if (!isGone(error)) logError(deps.logger, current.guildId, error);
      }
  }
  const { publishAt: _ignored, ...content } = patch;
  const updated = unwrap(
    await repo.updateContent(
      deps.botId,
      current.id,
      current.revision,
      published ? ['published'] : PENDING_STATUSES,
      published ? { title: content.title, body: content.body } : content,
      nowOf(deps),
    ),
  );
  return updated ? { status: 'edited', announcement: updated } : { status: 'conflict' };
};

/** Move a pending post to `publishAt`; `undefined` when it is no longer pending. */
export const rescheduleAnnouncement = async (
  deps: AnnouncementDeps,
  guildId: string,
  id: string,
  publishAt: number,
): Promise<Announcement | undefined> => {
  const updated = unwrap(
    await repoFor(deps, guildId).reschedule(deps.botId, id, publishAt, nowOf(deps)),
  );
  if (updated) scheduleAnnouncement(deps, updated);
  return updated;
};

/** Publish a pending post immediately as `publisher`. */
export const publishPendingNow = async (
  deps: AnnouncementDeps,
  guildId: string,
  id: string,
  publisherId: string,
): Promise<PublishOutcome> => {
  const now = nowOf(deps);
  const ready = unwrap(await repoFor(deps, guildId).reschedule(deps.botId, id, now, now));
  if (!ready) return { status: 'not_pending' };
  return publishAnnouncement(deps, guildId, id, publisherId);
};

/** Cancel a pending post; `false` when it was no longer pending. */
export const cancelAnnouncement = async (
  deps: AnnouncementDeps,
  guildId: string,
  id: string,
): Promise<boolean> => {
  const cancelled = unwrap(await repoFor(deps, guildId).cancel(deps.botId, id, nowOf(deps)));
  if (cancelled) new JobManager(deps.jobMap, deps.logger).cancel(announcementJobKey(id));
  return cancelled;
};

/**
 * Delete a published post's card and ping line and record it. A message
 * someone already removed counts as deleted, and so does a line that never
 * existed (posts from before the line, or without a role); other Discord
 * refusals propagate.
 */
export const deletePublishedAnnouncement = async (
  deps: AnnouncementDeps,
  current: Announcement,
): Promise<boolean> => {
  if (current.status !== 'published') return false;
  const guild = deps.client.guilds.cache.get(current.guildId);
  const channel = guild?.channels.cache.get(current.channelId);
  if (channel?.isTextBased()) {
    for (const messageId of [current.messageId, current.lineMessageId ?? null]) {
      if (messageId === null) continue;
      try {
        await channel.messages.delete(messageId);
      } catch (error: unknown) {
        if (!isGone(error)) throw error;
      }
    }
  }
  return unwrap(
    await repoFor(deps, current.guildId).markDeleted(deps.botId, current.id, nowOf(deps)),
  );
};
