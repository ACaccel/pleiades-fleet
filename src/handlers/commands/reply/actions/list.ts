import {
  MessageFlags,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions, CommandSuggestions } from '../../command';

import { requireGuildRepos } from '../../../require-guild-repos';

import { replyForError } from '../../../../infra/discord/reply-for-error';
import { getOptionalString } from '../../../../infra/discord/options';
import type { ReplyFilter } from '../../../../persistence/repositories/reply.repo';
import { REPLY_TYPES } from '../../../../persistence/schemas/reply.schema';
import { canDeleteReply } from '../shared/authority';
import { loadReplyPanel } from '../shared/panel-load';
import { buildReplyPanel } from '../shared/panel-view';

/** A keyword narrows the panel to that keyword's entries, whatever `type` says. */
const filterOf = (interaction: ChatInputCommandInteraction): ReplyFilter => {
  const keyword = getOptionalString(interaction, 'keyword');
  if (keyword !== undefined) return { type: 'keyword', input: keyword };
  const type = getOptionalString(interaction, 'type');
  return type === 'random' || type === 'keyword' ? { type } : {};
};

/**
 * `/reply list`: the private manager panel. Every member may browse; the
 * Delete buttons appear beside the entries the member may remove.
 */
export default class ReplyListAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [
      { name: 'keyword', required: false, maxLength: 100, autocomplete: true },
      { name: 'type', required: false, choices: REPLY_TYPES.map((value) => ({ value })) },
    ],
  };

  /** The guild's keywords containing what was typed. */
  public autocomplete = async (
    interaction: AutocompleteInteraction,
    bot: BaseBot,
  ): Promise<CommandSuggestions> => {
    const repos = interaction.guildId === null ? undefined : bot.getRepos(interaction.guildId);
    if (repos === undefined) return [];
    const result = await repos.reply.listKeywords();
    if (!result.ok) return [];
    const typed = interaction.options.getFocused().toLowerCase();
    return result.value
      .filter((keyword) => keyword.length <= 100 && keyword.toLowerCase().includes(typed))
      .map((keyword) => ({ name: keyword, value: keyword }));
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const repos = await requireGuildRepos(bot, interaction);
      if (repos === null) return;
      const model = await loadReplyPanel(repos.reply, {
        filter: filterOf(interaction),
        page: 0,
        canDelete: (createdBy) => canDeleteReply(interaction, bot, createdBy),
      });
      await interaction.editReply(buildReplyPanel(bot.t, model));
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:reply_panel.failed',
        interaction.guildId,
      );
    }
  }
}
