import type { ChatInputCommandInteraction, GuildMember } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { getOptionalNumber, getRequiredString } from '../../../infra/discord/options';
import { ancestorChannelIdsOf } from '../../../infra/discord';
import { isPunishable } from '../../../application/moderation-vote/punish';
import { startGovernedVote } from './governed-vote';
import { startLegacyVote } from './legacy-vote';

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
      const settings = bot.guildSettings;
      // Copy so a running poll keeps its starting parameters after later saves.
      const current = interaction.guildId
        ? settings?.get(interaction.guildId)?.settings.moderationVote
        : undefined;
      const preferences = current ? structuredClone(current) : undefined;
      const voteEnabled = (): boolean =>
        !settings ||
        (interaction.guildId !== null &&
          JSON.stringify(
            settings.get(interaction.guildId)?.settings.moderationVote.voterRoleIds.slice().sort(),
          ) === JSON.stringify(preferences?.voterRoleIds.slice().sort()) &&
          settings.isEnabled(
            interaction.guildId,
            'moderation_vote',
            interaction.channelId,
            ancestorChannelIdsOf(interaction.channel, interaction.guild?.channels.cache),
          ));
      if (settings && (!preferences || !voteEnabled())) {
        await interaction.editReply({
          content: bot.translator?.t('replies:ban_user.vote_cancelled') ?? '',
        });
        return;
      }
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
        Math.max(
          1,
          getOptionalNumber(interaction, 'duration') ?? preferences?.durationMinutes ?? 1,
        ),
      );

      const initiator = (interaction.member as GuildMember) || interaction.user;
      if (preferences)
        await startGovernedVote(interaction, bot, { preferences, member, initiator, duration });
      else await startLegacyVote(interaction, bot, { member, initiator, duration, voteEnabled });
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
