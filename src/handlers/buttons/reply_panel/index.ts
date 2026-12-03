/**
 * Buttons of the private `/reply list` panel: paging, the inline delete
 * question and its answer. Each press checks that the presser opened the
 * panel, rechecks delete authority against the stored entry, then
 * re-renders the panel in place from the store.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '../button-handler';

import { replyForError } from '../../../infra/discord/reply-for-error';
import type { ReplyRepo } from '../../../persistence/repositories/reply.repo';
import { canDeleteReply } from '../../commands/reply/shared/authority';
import { loadReplyPanel } from '../../commands/reply/shared/panel-load';
import { decodePanelId, type PanelPress } from '../../commands/reply/shared/panel-state';
import { buildReplyPanel, type PanelNotice } from '../../commands/reply/shared/panel-view';

export default class reply_panel extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const refuse = (key: string): Promise<unknown> =>
      interaction.reply({
        content: bot.t(`replies:reply_panel.${key}`),
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      });
    const press = decodePanelId(interaction.customId);
    if (press === undefined || interaction.guildId === null) {
      await refuse('stale');
      return;
    }
    if (interaction.message.interactionMetadata?.user.id !== interaction.user.id) {
      await refuse('not_yours');
      return;
    }
    const repo = bot.getRepos(interaction.guildId)?.reply;
    if (repo === undefined) {
      await refuse('unavailable');
      return;
    }
    try {
      await interaction.deferUpdate();
      const canDelete = (createdBy: string | null | undefined): boolean =>
        canDeleteReply(interaction, bot, createdBy);
      const notice = press.op === 'y' ? await deleteEntry(repo, press, canDelete) : undefined;
      const model = await loadReplyPanel(repo, {
        filter: press.filter,
        page: press.page,
        canDelete,
        ...(press.op === 'd' ? { confirming: press.target } : {}),
        ...(notice === undefined ? {} : { notice }),
      });
      await interaction.editReply(buildReplyPanel(bot.t, model));
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:reply_panel.failed',
        interaction.guildId,
        { followUpOnButton: true },
      );
    }
  }
}

/** Delete the confirmed entry if the presser still may; the outcome becomes the panel's notice. */
const deleteEntry = async (
  repo: ReplyRepo,
  press: PanelPress,
  canDelete: (createdBy: string | null | undefined) => boolean,
): Promise<PanelNotice> => {
  const found = await repo.findById(press.target);
  if (!found.ok) throw found.error;
  if (found.value === undefined) return 'gone';
  if (!canDelete(found.value.created_by)) return 'forbidden';
  const deleted = await repo.deleteById(press.target);
  if (!deleted.ok) throw deleted.error;
  return deleted.value ? 'deleted' : 'gone';
};
