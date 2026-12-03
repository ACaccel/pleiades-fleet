/**
 * Buttons of the private `/reply list` panel: paging, the inline delete
 * question and its answer. A confirmed deletion rechecks delete authority
 * against the stored entry before removing it.
 */
import type { ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '../button-handler';

import type { ReplyRepo } from '../../../persistence/repositories/reply.repo';
import { decodePanelId, type PanelPress } from '../../commands/reply/shared/panel-state';
import { respondToPanelPress } from '../../commands/reply/shared/panel-respond';
import type { PanelNotice } from '../../commands/reply/shared/panel-view';

export default class reply_panel extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const press = decodePanelId(interaction.customId);
    await respondToPanelPress(
      interaction,
      bot,
      press &&
        (async (repo, canDelete) => {
          const notice = press.op === 'y' ? await deleteEntry(repo, press, canDelete) : undefined;
          return {
            filter: press.filter,
            page: press.page,
            ...(press.op === 'd' ? { confirming: press.target } : {}),
            ...(notice === undefined ? {} : { notice }),
          };
        }),
    );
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
