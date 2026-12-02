import { GuildMember, MessageFlags, PermissionFlagsBits, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { v2Edit } from '../../../infra/discord/v2';
import { isEligibleVoter, rawTally } from '../../../application/moderation-vote/ballots';
import { cancelModerationVote } from '../../../application/moderation-vote/service';
import { buildTimeoutVoteCard } from '../../../application/moderation-vote/timeout-vote-view';
import { buildModerationVoteDepsFromBot } from '../../moderation-vote-deps';
import { ButtonHandler } from '../button-handler';

const ID = /^ban_vote\|(yes|no|cancel)\|([a-f0-9]{24})$/;

/**
 * Ballot and cancel buttons on a `/ban_user` card. Eligible members vote
 * until the deadline; the initiator, configured bot admins and members who
 * can time members out themselves may cancel.
 */
export default class ban_vote extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const respond = async (key: string): Promise<void> => {
      await interaction.reply({
        content: bot.translator?.t(`replies:ban_user.${key}`) ?? '',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    };
    try {
      const [, action, voteId] = ID.exec(interaction.customId) ?? [];
      if (!action || !voteId || !interaction.guildId) {
        await respond('ballot_stale');
        return;
      }
      const repo = bot.getRepos(interaction.guildId)?.moderationVote;
      if (!repo) {
        await respond('unavailable');
        return;
      }
      const vote = unwrap(await repo.find(bot.clientId, voteId));
      if (
        !vote ||
        vote.kind !== 'timeout' ||
        vote.ballotMode !== 'button' ||
        vote.channelId !== interaction.channelId
      ) {
        await respond('ballot_stale');
        return;
      }
      const userId = interaction.user.id;
      if (action === 'cancel') {
        const allowed =
          userId === vote.initiatorId ||
          bot.isAdmin(userId) ||
          interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) === true;
        if (!allowed) {
          await respond('cancel_forbidden');
          return;
        }
        if (!(await cancelModerationVote(buildModerationVoteDepsFromBot(bot), vote))) {
          await respond('ballot_closed');
          return;
        }
        await interaction.update(
          v2Edit([
            buildTimeoutVoteCard(
              bot.translator,
              vote,
              { ...rawTally(vote), status: 'cancelled', cancelledBy: userId },
              { persona: bot.personaName },
            ),
          ]),
        );
        return;
      }
      const member = interaction.member;
      const roleIds =
        member instanceof GuildMember ? [...member.roles.cache.keys()] : (member?.roles ?? []);
      if (!isEligibleVoter(vote, userId, interaction.user.bot, roleIds, new Set())) {
        await respond('ballot_not_eligible');
        return;
      }
      const choice = action === 'yes' ? 'yes' : 'no';
      const outcome = unwrap(
        await repo.castBallot(bot.clientId, vote.id, userId, choice, Date.now()),
      );
      if (outcome.status === 'closed') {
        await respond('ballot_closed');
        return;
      }
      await interaction.update(
        v2Edit([
          buildTimeoutVoteCard(bot.translator, outcome.vote, undefined, {
            flavor: bot.voteFlavor,
          }),
        ]),
      );
      await interaction.followUp({
        content:
          bot.translator?.t(
            outcome.status === 'retracted'
              ? 'replies:ban_user.ballot_retracted'
              : `replies:ban_user.ballot_cast_${choice}`,
          ) ?? '',
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:ban_user.ballot_failed',
        interaction.guildId,
      );
    }
  }
}
