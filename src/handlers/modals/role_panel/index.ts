/**
 * `/role panel` form submit: recheck the submitter and every chosen role,
 * refuse privately, and post the panel publicly only when all pass.
 */
import type { ModalSubmitInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ModalHandler } from '@modal';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { readRolePanelModal } from '../../commands/role/shared/panel-modal';
import {
  checkPanelRoles,
  panelAuthor,
  postRolePanel,
  refusePanel,
} from '../../commands/role/shared/panel-roles';

export default class role_panel extends ModalHandler {
  public override async execute(interaction: ModalSubmitInteraction, bot: BaseBot): Promise<void> {
    try {
      const member = panelAuthor(interaction);
      if (member === undefined) {
        await refusePanel(interaction, bot, 'replies:role_message.no_permission');
        return;
      }
      const roleIds = readRolePanelModal(interaction.fields);
      if (roleIds === undefined) {
        await refusePanel(interaction, bot, 'replies:role_message.no_valid_id');
        return;
      }
      const checked = checkPanelRoles(interaction, member, roleIds);
      if (!checked.ok) await refusePanel(interaction, bot, checked.key, checked.params);
      else await postRolePanel(interaction, bot, checked.roles);
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:role_message.failed',
        interaction.guildId,
      );
    }
  }
}
