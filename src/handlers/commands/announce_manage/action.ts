import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '../command';
import { openAnnouncementManager } from '../../announce-panel/interaction';

/** `/announce manage`: list scheduled, unpublished and recent posts privately. */
export default class announce_manage extends Command {
  constructor() {
    super();
    this.setConfig({ name: 'announce_manage', category: 'community', guildOnly: true });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await openAnnouncementManager(interaction, bot);
  }
}
