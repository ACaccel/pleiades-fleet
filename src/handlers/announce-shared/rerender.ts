import { ContainerBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { listManageable } from '../../application/announcement/manage';
import { repoFor } from '../../application/announcement/service';
import { unwrap } from '../../core/result';
import { renderPostCard } from './card-view';
import type { AnnounceComponentInteraction, AnnounceContext } from './context';
import type { AnnounceOrigin } from './custom-id';
import { renderManage } from './manage-view';
import { panelPayload, textBlock } from './preview-view';

/** Show the manage list at `page`, with `selectedId`'s card when it is listed. */
export const showManage = async (
  interaction: AnnounceComponentInteraction | ChatInputCommandInteraction,
  context: AnnounceContext,
  page: number,
  selectedId?: string,
  notice?: string,
): Promise<void> => {
  const posts = await listManageable(context.deps, context.guild.id);
  await interaction.editReply(
    renderManage(
      posts,
      page,
      selectedId,
      context.t,
      { timeZone: context.timeZone, now: Date.now() },
      notice,
    ),
  );
};

/** Redraw the view an action came from with the post's current state. */
export const rerender = async (
  interaction: AnnounceComponentInteraction,
  context: AnnounceContext,
  origin: AnnounceOrigin,
  postId: string,
  notice?: string,
): Promise<void> => {
  if (origin.kind === 'manage') {
    await showManage(interaction, context, origin.page, postId, notice);
    return;
  }
  const post = unwrap(
    await repoFor(context.deps, context.guild.id).find(context.deps.botId, postId),
  );
  await interaction.editReply(
    post
      ? renderPostCard(post, context.t, { timeZone: context.timeZone, now: Date.now() }, notice)
      : panelPayload([
          new ContainerBuilder().addTextDisplayComponents(
            textBlock(context.t('replies:announce.notice.gone')),
          ),
        ]),
  );
};
