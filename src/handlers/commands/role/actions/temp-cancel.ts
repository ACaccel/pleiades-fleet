import {
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions, CommandSuggestions } from '../../command';

import { cancelTempRole } from '../../../../application/temp-role/temp-role';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { getRequiredString } from '../../../../infra/discord/options';
import { scheduledDepsFromBot } from '../../../scheduled-deps';

/** The creator, a bot admin or a member with Manage Roles may end a temp role early. */
const mayCancel = (
  interaction: ChatInputCommandInteraction | AutocompleteInteraction,
  bot: BaseBot,
  creatorId: string,
): boolean =>
  creatorId === interaction.user.id ||
  bot.isAdmin(interaction.user.id) ||
  interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles) === true;

/**
 * `/role temp cancel`: end a temp role early; its creator or a role manager may.
 *
 * The role is a string option with autocomplete rather than Discord's role
 * picker, which offers every role in the server. Submitting is validated
 * again: a value that is not a stored temp role is refused privately.
 */
export default class RoleTempCancelAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [{ name: 'role', required: true, autocomplete: true }],
  };

  /** Active temp roles of this guild the member may cancel, matching what they typed. */
  public autocomplete = async (
    interaction: AutocompleteInteraction,
    bot: BaseBot,
  ): Promise<CommandSuggestions> => {
    const guild = interaction.guild;
    const repos = guild ? bot.getRepos(guild.id) : undefined;
    if (!guild || !repos) return [];
    const result = await repos.tempRole.listAll();
    if (!result.ok) return [];
    const typed = interaction.options.getFocused().toLowerCase();
    const now = Date.now();
    return result.value
      .filter((doc) => doc.expires_at > now)
      .filter((doc) => mayCancel(interaction, bot, doc.creator_id))
      .filter((doc) => doc.role_name.toLowerCase().includes(typed))
      .sort((a, b) => a.expires_at - b.expires_at)
      .map((doc) => ({ name: doc.role_name, value: doc.role_id }));
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const t = (key: string): string => bot.t(`replies:temp_role.${key}`);
    try {
      const guildId = interaction.guildId;
      if (guildId === null) return;
      const outcome = await cancelTempRole(
        scheduledDepsFromBot(bot),
        guildId,
        getRequiredString(interaction, 'role'),
        (creatorId) => mayCancel(interaction, bot, creatorId),
      );
      if (outcome.status === 'no_db') {
        await interaction.editReply({ content: bot.t('errors:db.not_found') });
        return;
      }
      const key = {
        cancelled: 'cancelled',
        not_temp_role: 'not_temp_role',
        forbidden: 'cancel_forbidden',
      };
      await interaction.editReply({ content: t(key[outcome.status]) });
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:temp_role.failed', interaction.guildId);
    }
  }
}
