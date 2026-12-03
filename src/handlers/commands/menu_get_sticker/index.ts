import type { MessageContextMenuCommandInteraction, ContextMenuCommandType } from 'discord.js';
import { ApplicationCommandType, MessageFlags } from 'discord.js';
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
    const t = (key: string, params?: Record<string, string | number>): string =>
      bot.t(`replies:menu_get_sticker.${key}`, params);
    const message = interaction.targetMessage;
    // A forwarded message carries its media only in its snapshots.
    const items = collectMedia([message, ...message.messageSnapshots.values()]);
    if (items.length === 0) {
      // Nothing to show publicly, so only the requester learns it.
      await interaction.reply({ content: t('not_found'), flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply();
    try {
      await interaction.editReply(mediaReply(items, t));
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:menu_get_sticker.failed',
        interaction.guildId,
        // An error must never edit `content` into the V2 reply.
        { privateAfterPublicReply: true },
      );
    }
  }
}
