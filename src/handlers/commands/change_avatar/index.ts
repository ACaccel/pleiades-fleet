import {
  MessageFlags,
  PermissionFlagsBits,
  time,
  TimestampStyles,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { logError } from '@core/logger';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { getRequiredString } from '../../../infra/discord/options';
import { canChangePersona } from './access';
import { reserveAvatarChange } from './cooldown';
import {
  findPersona,
  isAvatarRateLimit,
  PERSONAS,
  readPersonaAvatar,
  swapColorRole,
} from './persona';

export default class change_avatar extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'change_avatar',
      category: 'fun',
      guildOnly: true,
      // Registration default only; guild admins can override it, so
      // `execute` checks again.
      defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
      options: {
        string: [
          {
            name: 'identity',
            required: true,
            // Persona names come from the colocated `identity.json`, which
            // keeps the CJK choice labels out of this source file.
            choices: PERSONAS.map((persona) => ({ name: persona.name, value: persona.name })),
          },
        ],
      },
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    const t = (key: string, params?: Record<string, string>): string =>
      bot.translator?.t(key, params) ?? '';
    const refuse = (content: string): Promise<unknown> =>
      interaction.reply({ content, flags: MessageFlags.Ephemeral });
    const guild = interaction.guild;
    const me = guild?.members.me;
    if (!guild || !me) {
      await refuse(t('errors:command.bot_not_found'));
      return;
    }
    if (!canChangePersona(interaction, bot)) {
      await refuse(t('replies:change_avatar.manager_only'));
      return;
    }
    const persona = findPersona(getRequiredString(interaction, 'identity'));
    if (!persona) {
      await refuse(t('replies:change_avatar.new_role_not_found'));
      return;
    }
    const avatar = await readPersonaAvatar(persona);
    if (avatar === null) {
      await refuse(t('replies:change_avatar.avatar_missing'));
      return;
    }
    const reservation = reserveAvatarChange(bot.clientId);
    if (!reservation.ok) {
      await refuse(
        t('replies:change_avatar.cooldown', {
          at: time(Math.ceil(reservation.readyAt / 1000), TimestampStyles.RelativeTime),
        }),
      );
      return;
    }

    await interaction.deferReply();
    try {
      // The avatar is account-wide and rate-limited, so change it first:
      // when Discord refuses, nothing else has changed yet. A Discord
      // refusal keeps the claim; any other failure sent nothing, so it is
      // released.
      try {
        await me.client.user.setAvatar(avatar);
      } catch (error) {
        if (!isAvatarRateLimit(error)) {
          reservation.release();
          throw error;
        }
        logError(bot.logger, guild.id, error);
        await interaction.deleteReply();
        await interaction.followUp({
          content: t('replies:change_avatar.rate_limited'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const oldName = bot.getGuildInfo(guild.id)?.bot_name ?? '';
      await me.setNickname(persona.name);
      bot.updateBotName(guild.id, persona.name);
      await swapColorRole(me, persona);

      await interaction.editReply({
        content: t('replies:change_avatar.changed', { oldName, newName: persona.name }),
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
