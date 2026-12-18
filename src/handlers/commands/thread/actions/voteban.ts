import { MessageFlags, type ChatInputCommandInteraction, type Message } from 'discord.js';
import type { BaseBot } from '@bot';
import { logError } from '@core/logger';
import { MAX_THREAD_VOTE_BAN_MINUTES } from '@core/guild-settings';
import { unwrap } from '@core/result';
import type { CommandAction, CommandOptions } from '../../command';
import { getOptionalString, getRequiredString } from '../../../../infra/discord/options';
import { scheduleModerationVote } from '../../../../application/moderation-vote/service';
import { buildThreadVoteCard } from '../../../../application/moderation-vote/thread-vote-view';
import { v2Message } from '../../../../infra/discord/v2';
import { buildModerationVoteDepsFromBot } from '../../../moderation-shared/vote-deps';
import {
  requireThreadRepo,
  ThreadManagementError,
  threadManagementFailure,
} from '../../../thread-shared/management-common';
import { BAN_DURATION_MAX_LENGTH, readBanMinutes } from '../shared/ban-duration';
import { prepareThreadVote, threadVotePreferences } from '../shared/voteban-start';

export default class ThreadVotebanAction implements CommandAction {
  public readonly options: CommandOptions = {
    user: [{ name: 'user', required: true }],
    string: [{ name: 'duration', required: false, maxLength: BAN_DURATION_MAX_LENGTH }],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (!interaction.guild || !interaction.channel?.isThread())
        throw new ThreadManagementError('thread_only');
      const repo = requireThreadRepo(bot, interaction.guild.id);
      const votes = bot.getRepos(interaction.guild.id)?.moderationVote;
      if (!votes) throw new ThreadManagementError('unavailable');
      // Refresh the owner before checking protection; cached thread metadata can be stale.
      const thread = await interaction.channel.fetch();
      const deps = buildModerationVoteDepsFromBot(bot);
      const targetId = getRequiredString(interaction, 'user');
      const preferences = threadVotePreferences(bot, interaction.guild.id);
      const duration = getOptionalString(interaction, 'duration');
      if (duration !== undefined) {
        // A vote may ban for at most the server setting's limit.
        const minutes = readBanMinutes(duration, MAX_THREAD_VOTE_BAN_MINUTES);
        if (minutes === undefined) throw new ThreadManagementError('voteban_invalid_duration');
        preferences.banDurationMinutes = minutes;
      }
      const vote = await prepareThreadVote({
        deps,
        repo,
        thread,
        initiatorId: interaction.user.id,
        targetId,
        preferences,
        hasRecentFailure: async (since) =>
          unwrap(await votes.hasRecentFailure(bot.clientId, thread.id, targetId, since)),
        now: Date.now(),
      });
      const created = unwrap(await votes.create(vote));
      if (created !== 'created') throw new ThreadManagementError(`voteban_${created}`);
      let message: Message;
      try {
        message = await thread.send(
          v2Message([
            buildThreadVoteCard(bot.translator, {
              ...vote,
              messageId: null,
              status: 'open',
              ballots: {},
            }),
          ]),
        );
      } catch (error: unknown) {
        const closed = await votes.close(bot.clientId, vote.id, 'open', 'cancelled', Date.now());
        if (!closed.ok) logError(bot.logger, interaction.guild.id, closed.error);
        throw error;
      }
      const bound = await votes.bindMessage(bot.clientId, vote.id, message.id);
      if (!bound.ok) logError(bot.logger, interaction.guild.id, bound.error);
      scheduleModerationVote(deps, vote);
      await interaction.editReply({
        content: bot.t('replies:thread_moderation.voteban_started'),
      });
    } catch (error) {
      await threadManagementFailure(interaction, bot, error);
    }
  }
}
