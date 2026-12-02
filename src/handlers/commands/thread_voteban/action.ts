import { MessageFlags, type ChatInputCommandInteraction, type Message } from 'discord.js';
import type { BaseBot } from '@bot';
import { logError } from '@core/logger';
import { unwrap } from '@core/result';
import { Command } from '../command';
import { getOptionalNumber, getRequiredString } from '../../../infra/discord/options';
import { scheduleModerationVote } from '../../../application/moderation-vote/service';
import { buildThreadVoteCard } from '../../../application/moderation-vote/thread-vote-view';
import { v2Message } from '../../../infra/discord/v2';
import { buildModerationVoteDepsFromBot } from '../../moderation-vote-deps';
import {
  requireThreadRepo,
  ThreadManagementError,
  threadManagementFailure,
} from '../../thread-management-common';
import { prepareThreadVote, threadVotePreferences } from './start';

/** The longest ban a vote may impose, matching the server setting's limit. */
const MAX_BAN_HOURS = 168;

export default class thread_voteban extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'thread_voteban',
      category: 'community',
      guildOnly: true,
      options: {
        user: [{ name: 'user', required: true }],
        integer: [{ name: 'hours', required: false, min: 1, max: MAX_BAN_HOURS }],
      },
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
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
      const hours = getOptionalNumber(interaction, 'hours');
      // Discord bounds the option; clamp again for direct API calls.
      if (hours !== undefined)
        preferences.banDurationHours = Math.min(MAX_BAN_HOURS, Math.max(1, Math.trunc(hours)));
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
        content: bot.translator?.t('replies:thread_moderation.voteban_started') ?? '',
      });
    } catch (error) {
      await threadManagementFailure(interaction, bot, error);
    }
  }
}
