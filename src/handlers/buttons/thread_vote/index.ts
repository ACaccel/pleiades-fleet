import { GuildMember, MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { v2Edit } from '../../../infra/discord/v2';
import {
  requestVoteCardRefresh,
  settleVoteCard,
} from '../../../application/moderation-vote/card-refresh';
import { cancelModerationVote } from '../../../application/moderation-vote/service';
import { isEligibleVoter, rawTally } from '../../../application/moderation-vote/ballots';
import { buildThreadVoteCard } from '../../../application/moderation-vote/thread-vote-view';
import { buildModerationVoteDepsFromBot } from '../../moderation-vote-deps';
import { ButtonHandler } from '../button-handler';

const ID = /^thread_vote\|(yes|no|cancel)\|([a-f0-9]{24})$/;

/**
 * Ballot and cancel buttons on a `/thread voteban` card. Voting is open to
 * eligible members until the deadline; the thread owner, delegated managers,
 * bot admins and the initiator may cancel. A ballot is answered privately at
 * once and the card's tally follows in a coalesced redraw; a cancellation
 * redraws the card as its closing edit.
 */
export default class thread_vote extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const respond = async (key: string): Promise<void> => {
      await interaction.reply({
        content: bot.translator?.t(`replies:thread_moderation.${key}`) ?? '',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    };
    try {
      const [, action, voteId] = ID.exec(interaction.customId) ?? [];
      const thread = interaction.channel;
      if (!action || !voteId || !interaction.guildId || !thread?.isThread()) {
        await respond('voteban_stale');
        return;
      }
      const repos = bot.getRepos(interaction.guildId);
      if (!repos) {
        await respond('unavailable');
        return;
      }
      const vote = unwrap(await repos.moderationVote.find(bot.clientId, voteId));
      if (!vote || vote.kind !== 'thread_ban' || vote.channelId !== thread.id) {
        await respond('voteban_stale');
        return;
      }
      const userId = interaction.user.id;
      const deps = buildModerationVoteDepsFromBot(bot);
      if (action === 'cancel') {
        const allowed =
          userId === vote.initiatorId ||
          userId === thread.ownerId ||
          bot.isAdmin(userId) ||
          unwrap(await repos.threadModeration.isManager(bot.clientId, thread.id, userId));
        if (!allowed) {
          await respond('voteban_cancel_forbidden');
          return;
        }
        if (!(await cancelModerationVote(deps, vote))) {
          await respond('voteban_closed');
          return;
        }
        // Acknowledge before waiting for a redraw in flight.
        await interaction.deferUpdate();
        await settleVoteCard(deps, vote.id, () =>
          interaction.editReply(
            v2Edit([
              buildThreadVoteCard(bot.translator, vote, { ...rawTally(vote), status: 'cancelled' }),
            ]),
          ),
        );
        return;
      }
      const member = interaction.member;
      const roleIds =
        member instanceof GuildMember ? [...member.roles.cache.keys()] : (member?.roles ?? []);
      const blocked = unwrap(
        await repos.threadModeration.isBlocked(bot.clientId, thread.id, userId, Date.now()),
      );
      if (
        !isEligibleVoter(
          vote,
          userId,
          interaction.user.bot,
          roleIds,
          new Set(blocked ? [userId] : []),
        )
      ) {
        await respond('voteban_not_eligible');
        return;
      }
      const choice = action === 'yes' ? 'yes' : 'no';
      const outcome = unwrap(
        await repos.moderationVote.castBallot(bot.clientId, vote.id, userId, choice, Date.now()),
      );
      if (outcome.status === 'closed') {
        await respond('voteban_closed');
        return;
      }
      requestVoteCardRefresh(deps, interaction.guildId, vote.id, 'thread_ban', (latest) =>
        buildThreadVoteCard(bot.translator, latest),
      );
      await respond(
        outcome.status === 'retracted' ? 'voteban_retracted' : `voteban_cast_${choice}`,
      );
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:thread_moderation.voteban_failed',
        interaction.guildId,
      );
    }
  }
}
