import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction } from '../../command';
import { openAnnouncementManager } from '../../../announce-shared/interaction';

/** `/announce manage`: list scheduled, unpublished and recent posts privately. */
export default class AnnounceManageAction implements CommandAction {
  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await openAnnouncementManager(interaction, bot);
  }
}
