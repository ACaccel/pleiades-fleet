import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';
import { reportAnnounceError } from '../../../announce-shared/context';
import { openAnnouncementDraft } from '../../../announce-shared/interaction';

/** `/announce create`: open the form; nothing is stored until the preview is confirmed. */
export default class AnnounceCreateAction implements CommandAction {
  public readonly options: CommandOptions = { attachment: [{ name: 'image', required: false }] };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    try {
      await openAnnouncementDraft(interaction, bot);
    } catch (error: unknown) {
      await reportAnnounceError(interaction, bot, error);
    }
  }
}
