import {
  escapeMarkdown,
  MessageFlags,
  time,
  TimestampStyles,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { logError } from '@core/logger';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { getRequiredString } from '../../../infra/discord/options';
import type { CommandSuggestions } from '../command';
import { reserveAvatarChange } from './cooldown';
import { findPersona, isAvatarRateLimit, personaSuggestions, swapColorRole } from './persona';

/**
 * Switch the bot's avatar, nickname and colour role in this server to one
 * of the personas its managers set up in `/settings`. Any member may use it
 * while the entertainment switch allows; the middleware applies that switch
 * and the per-member cooldown, this handler the per-server one.
 */
export default class change_avatar extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'change_avatar',
      category: 'fun',
      guildOnly: true,
      options: { string: [{ name: 'identity', required: true, autocomplete: true }] },
    });
  }

  public override autocomplete(
    interaction: AutocompleteInteraction,
    bot: BaseBot,
  ): Promise<CommandSuggestions> {
    const personas = interaction.guildId
      ? bot.guildSettings?.get(interaction.guildId)?.settings.personas.items
      : undefined;
    return Promise.resolve(personaSuggestions(personas ?? [], interaction.options.getFocused()));
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    const refuse = async (key: string, params?: Record<string, string>): Promise<void> => {
      await interaction.reply({ content: bot.t(key, params), flags: MessageFlags.Ephemeral });
    };
    const guild = interaction.guild;
    const me = guild?.members.me;
    const settings = guild ? bot.guildSettings?.get(guild.id)?.settings.personas : undefined;
    if (!guild || !me || !settings) {
      await refuse('errors:command.bot_not_found');
      return;
    }
    const persona = findPersona(settings.items, getRequiredString(interaction, 'identity'));
    if (!persona) {
      await refuse('replies:change_avatar.new_role_not_found');
      return;
    }
    const avatar = await bot.guildSettings?.images?.read('personas', guild.id, persona.avatarFile);
    if (!avatar) {
      await refuse('replies:change_avatar.avatar_missing');
      return;
    }
    const reservation = reserveAvatarChange(
      bot.clientId,
      guild.id,
      settings.cooldownMinutes * 60_000,
    );
    if (!reservation.ok) {
      const at = time(Math.ceil(reservation.readyAt / 1000), TimestampStyles.RelativeTime);
      await refuse('replies:change_avatar.cooldown', { at });
      return;
    }

    await interaction.deferReply();
    try {
      const oldName = me.displayName;
      // This server's profile only: never `client.user.setAvatar`, which is account-wide.
      // A Discord refusal keeps the claim; any other failure sent nothing, so it is released.
      try {
        await guild.members.editMe({ avatar, nick: persona.name });
      } catch (error) {
        if (!isAvatarRateLimit(error)) {
          reservation.release();
          throw error;
        }
        logError(bot.logger, guild.id, error);
        await interaction.deleteReply();
        await interaction.followUp({
          content: bot.t('replies:change_avatar.rate_limited'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      bot.updateBotName(guild.id, persona.name);
      await swapColorRole(me, persona, settings.items);
      await interaction.editReply({
        content: bot.t('replies:change_avatar.changed', {
          oldName: escapeMarkdown(oldName),
          newName: escapeMarkdown(persona.name),
        }),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:change_avatar.failed',
        interaction.guildId,
        { privateAfterPublicReply: true },
      );
    }
  }
}
