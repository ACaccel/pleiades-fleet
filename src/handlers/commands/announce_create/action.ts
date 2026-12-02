import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '../command';
import { reportAnnounceError } from '../../announce-panel/context';
import { openAnnouncementDraft } from '../../announce-panel/interaction';

/** `/announce create`: open the form; nothing is stored until the preview is confirmed. */
export default class announce_create extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'announce_create',
      category: 'community',
      guildOnly: true,
      options: { attachment: [{ name: 'image', required: false }] },
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    try {
      await openAnnouncementDraft(interaction, bot);
    } catch (error: unknown) {
      await reportAnnounceError(interaction, bot, error);
    }
  }
}
