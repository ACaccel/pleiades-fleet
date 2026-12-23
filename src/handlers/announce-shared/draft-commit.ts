import type { BaseBot } from '@bot';
import { createAnnouncement, repoFor } from '../../application/announcement/service';
import { unwrap } from '../../core/result';
import { downloadDiscordImage } from '../../infra/discord/image-download';
import { ANNOUNCEMENT_IMAGE_MAX_BYTES } from '../../persistence/schemas/announcement.schema';
import { renderPostCard } from './card-view';
import type { AnnounceComponentInteraction, AnnounceContext } from './context';
import { checkDraft } from './draft-check';
import { renderPreview } from './preview-view';
import { announceSessions, AnnounceNotice, type AnnounceSession } from './session';

/** Store the draft, then publish it now or schedule it, and show the post's card. */
export const commitDraft = async (
  interaction: AnnounceComponentInteraction,
  context: AnnounceContext,
  session: AnnounceSession,
  bot: BaseBot,
): Promise<void> => {
  const now = Date.now();
  const check = await checkDraft(context, session.draft, now);
  const { draft } = session;
  if (check.problems.length > 0 || check.publishAt === undefined || draft.channelId === null) {
    await interaction.editReply(renderPreview(session, check, context.t, context.timeZone, now));
    return;
  }
  let image = null;
  if (draft.image) {
    const downloaded = await downloadDiscordImage(draft.image.url, ANNOUNCEMENT_IMAGE_MAX_BYTES);
    if (!downloaded.ok)
      throw new AnnounceNotice(`replies:announce.problem.image_${downloaded.reason}`);
    const extension = downloaded.contentType.slice('image/'.length);
    image = {
      name: `announcement.${extension}`,
      contentType: downloaded.contentType,
      size: downloaded.bytes.length,
      data: downloaded.bytes,
    };
  }
  const { announcement } = await createAnnouncement(
    context.deps,
    {
      guildId: context.guild.id,
      channelId: draft.channelId,
      authorId: context.member.id,
      title: draft.title,
      body: draft.body,
      roleId: draft.roleId,
      accent: draft.accent,
      showAuthor: draft.showAuthor,
      image,
      publishAt: check.publishAt ?? now,
    },
    context.member.id,
  );
  announceSessions(bot).close(session.id);
  const stored =
    unwrap(
      await repoFor(context.deps, context.guild.id).find(context.deps.botId, announcement.id),
    ) ?? announcement;
  const notice =
    stored.status === 'published'
      ? 'published'
      : stored.status === 'scheduled'
        ? 'scheduled'
        : 'not_published';
  await interaction.editReply(
    renderPostCard(
      stored,
      context.t,
      { timeZone: context.timeZone, now: Date.now() },
      context.t(`replies:announce.notice.${notice}`),
    ),
  );
};
