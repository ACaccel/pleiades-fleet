/**
 * Announcement lifecycle shared by `/announce` and the recovery plugin:
 * publish a stored post at most once, schedule it, and reschedule every
 * scheduled post after a restart or a guild database recovery.
 *
 * Publishing claims the post (`scheduled` to `publishing`, recording the
 * claiming process) with a conditional update, so a timer, a recovery and a
 * staff action publish it once. Recovery reads the claim: a post an earlier
 * process left in `publishing` is failed as interrupted and never retried,
 * because it may already have been posted. Scheduled posts overdue by at most
 * {@link LATE_PUBLISH_WINDOW_MS} publish late; older ones are marked missed,
 * which staff can still reschedule or publish now.
 *
 * A post with a role is two messages, the ping line and then the card; the
 * record keeps both message IDs. The image is uploaded from the stored bytes
 * as `attachment://<name>`, never linked, since the original URL expires.
 * Unsent drafts and edit forms live in the handlers' memory and are lost on
 * restart; nothing is stored before the staff member schedules or publishes.
 */
import { randomBytes } from 'node:crypto';
import { AttachmentBuilder, type Guild, type GuildMember } from 'discord.js';
import { bindTranslator, withGuildContext } from '../../core/i18n';
import { logError } from '../../core/logger';
import { unwrap } from '../../core/result';
import { retryWithBackoff } from '../../core/retry';
import { JobManager } from '../../core/scheduling';
import { ancestorChannelIdsOf } from '../../infra/discord';
import type {
  Announcement,
  AnnouncementFailure,
  AnnouncementRepo,
  NewAnnouncement,
} from '../../persistence/repositories/announcement.repo';
import {
  canPublishAnnouncements,
  checkAnnouncementTarget,
  type AnnouncementPermission,
} from './access';
import { nowOf, type AnnouncementDeps } from './deps';
import { buildAnnouncementLine, buildAnnouncementMessage } from './render';

export const announcementJobKey = (id: string): string => `announcement:${id}`;

/** A post the bot was down for publishes late within this window, and is missed after it. */
export const LATE_PUBLISH_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Marks the posts this process claims, so recovery can tell interrupted claims apart. */
const PROCESS_ID = randomBytes(12).toString('hex');

export type PublishOutcome =
  | { readonly status: 'published'; readonly announcement: Announcement }
  | {
      readonly status: 'failed';
      readonly failure: AnnouncementFailure;
      readonly missing?: readonly AnnouncementPermission[];
      readonly subject?: 'bot' | 'publisher';
    }
  | { readonly status: 'not_pending' };

export const repoFor = (deps: AnnouncementDeps, guildId: string): AnnouncementRepo => {
  const repo = deps.registry.getRepos(guildId)?.announcement;
  if (!repo) throw new Error('Announcement repository unavailable');
  return repo;
};

export const announcementUrl = (
  announcement: Pick<Announcement, 'guildId' | 'channelId' | 'messageId'>,
): string =>
  `https://discord.com/channels/${announcement.guildId}/${announcement.channelId}/${announcement.messageId ?? ''}`;

const isDiscordCode = (error: unknown, codes: readonly number[]): boolean =>
  error !== null &&
  typeof error === 'object' &&
  'code' in error &&
  typeof error.code === 'number' &&
  codes.includes(error.code);

/** The member, or `undefined` once they left the guild; other failures propagate. */
export const fetchMember = async (
  guild: Guild,
  userId: string,
): Promise<GuildMember | undefined> => {
  try {
    return await guild.members.fetch({ user: userId, force: true });
  } catch (error: unknown) {
    if (isDiscordCode(error, [10007, 10013])) return undefined;
    throw error;
  }
};

/** Whether the guild's settings allow announcements in `channelId`. */
export const announcementsEnabledIn = (
  deps: Pick<AnnouncementDeps, 'settings'>,
  guild: Guild,
  channelId: string,
): boolean => {
  if (!deps.settings) return true;
  const channel = guild.channels.cache.get(channelId);
  return deps.settings.isEnabled(
    guild.id,
    'announcements',
    channelId,
    ancestorChannelIdsOf(channel, guild.channels.cache),
  );
};

type Delivery =
  | { readonly status: 'delivered'; readonly messageId: string; readonly lineMessageId?: string }
  | Extract<PublishOutcome, { status: 'failed' }>;

const deliver = async (
  deps: AnnouncementDeps,
  announcement: Announcement,
  publisherId: string,
): Promise<Delivery> => {
  const guild = deps.client.guilds.cache.get(announcement.guildId);
  if (!guild) return { status: 'failed', failure: 'channel_unavailable' };
  if (!announcementsEnabledIn(deps, guild, announcement.channelId))
    return { status: 'failed', failure: 'feature_disabled' };
  const publisher = await fetchMember(guild, publisherId);
  if (!publisher) return { status: 'failed', failure: 'publisher_unavailable' };
  if (!canPublishAnnouncements(publisher, deps.settings?.get(guild.id)?.settings, deps.isAdmin))
    return { status: 'failed', failure: 'publisher_unauthorized' };
  const target = await checkAnnouncementTarget(guild, {
    channelId: announcement.channelId,
    roleId: announcement.roleId,
    hasImage: announcement.image !== null,
    publisher,
  });
  if (!target.ok) {
    const { ok: _ok, ...failed } = target;
    return { status: 'failed', ...failed };
  }
  if (announcement.image && !announcement.imageData)
    return { status: 'failed', failure: 'image_unavailable' };
  const t = bindTranslator(deps.translator);
  const view = {
    ...announcement,
    imageUrl: announcement.image ? `attachment://${announcement.image.name}` : null,
  };
  const message = buildAnnouncementMessage(view, t);
  const line = buildAnnouncementLine(view, t);
  // The line is the only message that pings and the one a push notification
  // shows; the card follows it. A card that cannot be sent takes the line back.
  const sentLine = line ? await target.channel.send(line) : undefined;
  try {
    const sent = await target.channel.send({
      ...message,
      files:
        announcement.image && announcement.imageData
          ? [new AttachmentBuilder(announcement.imageData, { name: announcement.image.name })]
          : [],
    });
    return {
      status: 'delivered',
      messageId: sent.id,
      ...(sentLine ? { lineMessageId: sentLine.id } : {}),
    };
  } catch (error: unknown) {
    if (sentLine)
      await target.channel.messages
        .delete(sentLine.id)
        .catch((cleanup: unknown) => logError(deps.logger, announcement.guildId, cleanup));
    throw error;
  }
};

/**
 * Publish a scheduled post. Claiming it is atomic, so a timer, a recovery
 * and a staff action racing for one post publish it once. `publisherId`
 * is whoever publishes it now; a timer publishes as the author.
 */
export const publishAnnouncement = async (
  deps: AnnouncementDeps,
  guildId: string,
  id: string,
  publisherId?: string,
): Promise<PublishOutcome> =>
  withGuildContext(deps.translator, guildId, async () => {
    new JobManager(deps.jobMap, deps.logger).cancel(announcementJobKey(id));
    const repo = repoFor(deps, guildId);
    const claimed = unwrap(await repo.claim(deps.botId, id, PROCESS_ID, nowOf(deps)));
    if (!claimed) return { status: 'not_pending' };
    const publisher = publisherId ?? claimed.authorId;
    let delivery: Delivery;
    try {
      delivery = await deliver(deps, claimed, publisher);
    } catch (error: unknown) {
      logError(deps.logger, guildId, error);
      delivery = { status: 'failed', failure: 'send_failed' };
    }
    const settle = async (): Promise<boolean> =>
      delivery.status === 'failed'
        ? unwrap(await repo.markFailed(deps.botId, id, PROCESS_ID, delivery.failure, nowOf(deps)))
        : unwrap(
            await repo.markPublished(deps.botId, id, PROCESS_ID, {
              messageId: delivery.messageId,
              ...(delivery.lineMessageId === undefined
                ? {}
                : { lineMessageId: delivery.lineMessageId }),
              publishedBy: publisher,
              at: nowOf(deps),
            }),
          );
    // A post left in `publishing` is failed as interrupted on the next start.
    await retryWithBackoff(settle).catch((error: unknown) => logError(deps.logger, guildId, error));
    if (delivery.status === 'failed') return delivery;
    const stored = unwrap(await repo.find(deps.botId, id));
    return stored ? { status: 'published', announcement: stored } : { status: 'not_pending' };
  });

/** Publish at `publishAt`, or now when that time already passed. */
export const scheduleAnnouncement = (
  deps: AnnouncementDeps,
  announcement: Pick<Announcement, 'id' | 'guildId' | 'publishAt'>,
): void => {
  const jobs = new JobManager(deps.jobMap, deps.logger);
  const key = announcementJobKey(announcement.id);
  jobs.cancel(key);
  const run = async (): Promise<void> => {
    await publishAnnouncement(deps, announcement.guildId, announcement.id);
  };
  if (announcement.publishAt <= nowOf(deps)) {
    void run().catch((error: unknown) => logError(deps.logger, announcement.guildId, error));
    return;
  }
  jobs.schedule(key, new Date(announcement.publishAt), run);
};

/** Store a new post, then publish it now or schedule it. */
export const createAnnouncement = async (
  deps: AnnouncementDeps,
  input: Omit<NewAnnouncement, 'id' | 'botId' | 'createdAt'>,
  publisherId: string,
): Promise<{ readonly announcement: Announcement; readonly outcome?: PublishOutcome }> => {
  const now = nowOf(deps);
  const announcement = unwrap(
    await repoFor(deps, input.guildId).create(
      { ...input, id: randomBytes(9).toString('base64url'), botId: deps.botId, createdAt: now },
      now,
    ),
  );
  if (announcement.publishAt > now) {
    scheduleAnnouncement(deps, announcement);
    return { announcement };
  }
  const outcome = await publishAnnouncement(
    deps,
    announcement.guildId,
    announcement.id,
    publisherId,
  );
  return { announcement, outcome };
};

/**
 * Reschedule every scheduled post, for all guilds or the one whose database
 * recovered. Posts overdue by at most a day publish late; older ones are
 * marked missed. Posts an earlier process claimed are failed as interrupted.
 */
export const rebootAnnouncements = async (
  deps: AnnouncementDeps,
  recoveredGuildId?: string,
): Promise<void> => {
  const guildIds =
    recoveredGuildId === undefined ? deps.registry.listGuildIds() : [recoveredGuildId];
  await Promise.all(
    guildIds.map((guildId) =>
      withGuildContext(deps.translator, guildId, async () => {
        try {
          const repo = deps.registry.getRepos(guildId)?.announcement;
          if (!repo) return;
          await retryWithBackoff(async () =>
            unwrap(await repo.failInterrupted(deps.botId, PROCESS_ID, nowOf(deps))),
          );
          const scheduled = await retryWithBackoff(async () =>
            unwrap(await repo.listScheduled(deps.botId)),
          );
          for (const announcement of scheduled) {
            const overdue = nowOf(deps) - announcement.publishAt;
            if (overdue > LATE_PUBLISH_WINDOW_MS)
              unwrap(await repo.markMissed(deps.botId, announcement.id, nowOf(deps)));
            else scheduleAnnouncement(deps, announcement);
          }
        } catch (error: unknown) {
          logError(deps.logger, guildId, error);
        }
      }),
    ),
  );
};
