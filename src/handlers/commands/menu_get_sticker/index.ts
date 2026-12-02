import type { MessageContextMenuCommandInteraction, ContextMenuCommandType } from 'discord.js';
import { ApplicationCommandType } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { collectMedia } from './collect-media';
import { mediaReply } from './view';

export default class menu_get_sticker extends Command {
  constructor() {
    super();
    this.setConfig({
      // Stable ASCII id; the user-facing Discord name is resolved
      // from `commands:menu_get_sticker.name`.
      name: 'menu_get_sticker',
      category: 'utility',
      type: ApplicationCommandType.Message as ContextMenuCommandType,
    });
  }

  public override async execute(
    interaction: MessageContextMenuCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply();
    const t = (key: string, params?: Record<string, string | number>): string =>
      bot.translator?.t(`replies:menu_get_sticker.${key}`, params) ?? '';
    // Once the V2 reply has been tried, an error must not edit `content` into it.
    let replied = false;
    try {
      const message = interaction.targetMessage;
      // A forwarded message carries its media only in its snapshots.
      const items = collectMedia([message, ...message.messageSnapshots.values()]);
      if (items.length === 0) {
        await interaction.editReply({ content: t('not_found') });
        return;
      }

      replied = true;
      await interaction.editReply(mediaReply(items, t));
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:menu_get_sticker.failed',
        interaction.guildId,
        { privateAfterPublicReply: replied },
      );
    }
  }
}
