import type { ChatInputCommandInteraction, GuildMember } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { getOptionalNumber, getRequiredString } from '../../../infra/discord/options';
import { ancestorChannelIdsOf } from '../../../infra/discord';
import { isPunishable } from '../../../application/moderation-vote/punish';
import { startGovernedVote } from './governed-vote';

export default class ban_user extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'ban_user',
      category: 'fun',
      guildOnly: true,
      options: {
        user: [
          {
            name: 'user',
            required: true,
          },
        ],
        integer: [{ name: 'duration', required: false, min: 1, max: 5 }],
      },
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply();
    try {
      const guildId = interaction.guildId;
      const settings = bot.guildSettings;
      const current = guildId ? settings?.get(guildId)?.settings.moderationVote : undefined;
      if (
        !guildId ||
        !current ||
        !settings?.isEnabled(
          guildId,
          'moderation_vote',
          interaction.channelId,
          ancestorChannelIdsOf(interaction.channel, interaction.guild?.channels.cache),
        )
      ) {
        await interaction.editReply({
          content: bot.translator?.t('replies:ban_user.vote_cancelled') ?? '',
        });
        return;
      }
      // Copy so a running poll keeps its starting parameters after later saves.
      const preferences = structuredClone(current);
      const user = getRequiredString(interaction, 'user');
      const guild = interaction.guild;
      const member = guild?.members.cache.get(user);
      if (!guild || !member) {
        await interaction.editReply({
          content: bot.translator?.t('errors:command.user_not_found') ?? '',
        });
        return;
      }
      // Untouchable members are message-banned instead, so only the two
      // protected groups, or a bot that can do neither, refuse the vote.
      const refusal = member.user.bot
        ? 'cannot_ban_bot'
        : bot.isAdmin(member.id)
          ? 'cannot_ban_admin'
          : !isPunishable(member, guild)
            ? 'target_ineligible'
            : undefined;
      if (refusal) {
        await interaction.editReply({
          content: bot.translator?.t(`replies:ban_user.${refusal}`) ?? '',
        });
        return;
      }

      // Discord bounds the option to 1-5; clamp again for direct API calls.
      const duration = Math.min(
        5,
        Math.max(1, getOptionalNumber(interaction, 'duration') ?? preferences.durationMinutes),
      );

      const initiator = (interaction.member as GuildMember) || interaction.user;
      await startGovernedVote(interaction, bot, { preferences, member, initiator, duration });
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:ban_user.failed',
        interaction.guild?.id,
      );
    }
  }
}
