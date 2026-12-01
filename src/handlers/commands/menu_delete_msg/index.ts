import type {
  ContextMenuCommandType,
  Message,
  MessageContextMenuCommandInteraction,
} from 'discord.js';
import {
  ApplicationCommandType,
  DiscordAPIError,
  MessageFlags,
  RESTJSONErrorCodes,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { replyForError } from '../../../infra/discord/reply-for-error';
import {
  hasStatefulComponents,
  isBlockedByComponents,
  isOrdinaryReply,
  resolveDeleteBasis,
} from './authority';

const isUnknownMessage = (error: unknown): boolean =>
  error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage;

/** Author of the message a reply points at; a deleted or unreachable parent has none. */
const repliedAuthorId = async (message: Message): Promise<string | undefined> => {
  try {
    return (await message.fetchReference()).author.id;
  } catch (error: unknown) {
    if (isUnknownMessage(error)) return undefined;
    throw error;
  }
};

/** Lets the people a bot message concerns remove it without Discord's Manage Messages. */
export default class menu_delete_msg extends Command {
  constructor() {
    super();
    this.setConfig({
      // Stable ASCII id; the user-facing Discord name is resolved
      // from `commands:menu_delete_msg.name`.
      name: 'menu_delete_msg',
      category: 'utility',
      type: ApplicationCommandType.Message as ContextMenuCommandType,
    });
  }

  public override async execute(
    interaction: MessageContextMenuCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const reply = async (key: string): Promise<void> => {
      await interaction.editReply({
        content: bot.translator?.t(`replies:menu_delete_msg.${key}`) ?? '',
      });
    };
    try {
      const message = interaction.targetMessage;
      if (message.author.id !== bot.clientId) {
        await reply('not_own');
        return;
      }
      const basis = await resolveDeleteBasis(
        {
          userId: interaction.user.id,
          guildId: interaction.guildId,
          memberPermissions: interaction.memberPermissions,
          isAdmin: bot.isAdmin(interaction.user.id),
        },
        {
          interactionUserId: message.interactionMetadata?.user.id,
          isReply: isOrdinaryReply(message.reference),
        },
        () => repliedAuthorId(message),
      );
      if (basis === undefined) {
        await reply('forbidden');
        return;
      }
      if (isBlockedByComponents(basis, hasStatefulComponents(message.components))) {
        await reply('protected');
        return;
      }
      try {
        await message.delete();
      } catch (error: unknown) {
        if (!isUnknownMessage(error)) throw error;
        await reply('gone');
        return;
      }
      bot.logger?.info(
        {
          guildId: interaction.guildId,
          channelId: message.channelId,
          messageId: message.id,
          userId: interaction.user.id,
          basis,
        },
        'menu_delete_msg: deleted bot message',
      );
      await reply('deleted');
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:menu_delete_msg.failed',
        interaction.guildId,
      );
    }
  }
}
