import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { announceContext, reportAnnounceError, type AnnounceComponentInteraction } from './context';
import { parseAnnounceId } from './custom-id';
import { handleDraftInteraction } from './draft-actions';
import { showManage } from './rerender';
import { AnnounceNotice } from './session';
import { handleStoredInteraction } from './stored-actions';

export { openAnnouncementDraft } from './draft-actions';

/** `/announce manage`: the private list of pending and recent posts. */
export const openAnnouncementManager = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await showManage(interaction, await announceContext(interaction, bot), 0);
  } catch (error: unknown) {
    await reportAnnounceError(interaction, bot, error);
  }
};

/** Every `announce|…` button, form and select menu. */
export const handleAnnounceInteraction = async (
  interaction: AnnounceComponentInteraction,
  bot: BaseBot,
): Promise<void> => {
  try {
    const id = parseAnnounceId(interaction.customId);
    if (!id) throw new AnnounceNotice('replies:announce.invalid');
    if (id.action.startsWith('d_')) {
      await handleDraftInteraction(interaction, bot, id);
      return;
    }
    if (id.action.startsWith('s_')) {
      await handleStoredInteraction(interaction, bot, id);
      return;
    }
    const page = Number(id.target);
    if (!Number.isInteger(page)) throw new AnnounceNotice('replies:announce.invalid');
    await interaction.deferUpdate();
    const context = await announceContext(interaction, bot);
    const selected =
      id.action === 'm_pick' && interaction.isStringSelectMenu()
        ? interaction.values[0]
        : undefined;
    await showManage(interaction, context, page, selected);
  } catch (error: unknown) {
    await reportAnnounceError(interaction, bot, error);
  }
};
