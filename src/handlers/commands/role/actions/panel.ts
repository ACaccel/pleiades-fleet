import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { replyForError } from '../../../../infra/discord/reply-for-error';
import { getOptionalString } from '../../../../infra/discord/options';
import { buildRolePanelModal } from '../shared/panel-modal';
import { checkPanelRoles, panelAuthor, postRolePanel, refusePanel } from '../shared/panel-roles';

/**
 * `/role panel`: post a self-service role panel. With `role`, the panel
 * offers that role at once; without, a form picks up to 25 roles.
 */
export default class RolePanelAction implements CommandAction {
  public readonly options: CommandOptions = { role: [{ name: 'role', required: false }] };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    try {
      if (interaction.guild === null) {
        await refusePanel(interaction, bot, 'errors:command.guild_not_found');
        return;
      }
      const member = panelAuthor(interaction);
      if (member === undefined) {
        await refusePanel(interaction, bot, 'replies:role_message.no_permission');
        return;
      }
      const roleId = getOptionalString(interaction, 'role');
      if (roleId === undefined) {
        await interaction.showModal(buildRolePanelModal(bot.t));
        return;
      }
      const checked = checkPanelRoles(interaction, member, [roleId]);
      if (!checked.ok) await refusePanel(interaction, bot, checked.key, checked.params);
      else await postRolePanel(interaction, bot, checked.roles);
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:role_message.failed',
        interaction.guild?.id,
      );
    }
  }
}
