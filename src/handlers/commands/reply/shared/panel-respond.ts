/**
 * Press handling shared by the `/reply list` panel's buttons and its type
 * menu: only the member who opened the panel may use it, and every press
 * re-reads the store and re-renders the panel in place.
 */
import { MessageFlags, type ButtonInteraction, type StringSelectMenuInteraction } from 'discord.js';
import type { BaseBot } from '@bot';

import { replyForError } from '../../../../infra/discord/reply-for-error';
import type { ReplyRepo } from '../../../../persistence/repositories/reply.repo';
import { canDeleteReply } from './authority';
import { loadReplyPanel, type PanelRequest } from './panel-load';
import { buildReplyPanel } from './panel-view';

type CanDelete = PanelRequest['canDelete'];

/** What a press asks the panel to show; may act on the store first. */
export type PanelPlan = (
  repo: ReplyRepo,
  canDelete: CanDelete,
) => Promise<Omit<PanelRequest, 'canDelete'>>;

/**
 * Answers a panel press. `plan` is `undefined` for a malformed custom ID or
 * value, which is refused as stale.
 */
export const respondToPanelPress = async (
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  bot: BaseBot,
  plan: PanelPlan | undefined,
): Promise<void> => {
  const refuse = (key: string): Promise<unknown> =>
    interaction.reply({
      content: bot.t(`replies:reply_panel.${key}`),
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
    });
  if (plan === undefined || interaction.guildId === null) {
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
    const canDelete: CanDelete = (createdBy) => canDeleteReply(interaction, bot, createdBy);
    const request = await plan(repo, canDelete);
    const model = await loadReplyPanel(repo, { ...request, canDelete });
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
};
