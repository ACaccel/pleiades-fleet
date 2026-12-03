import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';
import { MAX_TEMP_ROLE_DAYS } from '../../../../application/temp-role/temp-role';
import { handleTempRoleCreate } from '../shared/temp-role-create';
import { parseTempRoleConfig } from '../shared/config';
import { replyForError } from '../../../../infra/discord/reply-for-error';

export default class RoleTempCreateAction implements CommandAction {
  public readonly options: CommandOptions = {
    // Leaves room for the prefix within Discord's 100-character role names.
    string: [{ name: 'name', required: true, minLength: 1, maxLength: 90 }],
    integer: [{ name: 'days', required: false, min: 1, max: MAX_TEMP_ROLE_DAYS }],
  };

  public validateBotConfig(config: unknown): void {
    parseTempRoleConfig(config);
  }

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    try {
      await handleTempRoleCreate(interaction, bot);
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:temp_role.failed',
        interaction.guild?.id,
      );
    }
  }
}
