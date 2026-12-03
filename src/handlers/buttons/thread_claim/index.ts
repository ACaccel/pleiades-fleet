import { MessageFlags } from 'discord.js';
import type { ButtonInteraction, ThreadChannel } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import type { ThreadClaim } from '../../../persistence/repositories/thread-moderation.repo';
import { ButtonHandler } from '../button-handler';
import { notifyClaimApplicant } from '../../thread-shared/claim-view';
import {
  requireThreadRepo,
  ThreadManagementError,
  threadManagementFailure,
} from '../../thread-shared/management-common';
import {
  approvalThread,
  loadReviewableClaim,
  readClaimButton,
  refreshReviewerCards,
} from './review';

/** A reviewer approves or rejects a thread claim from the card in their DMs. */
export default class thread_claim extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const button = readClaimButton(interaction, bot);
      const { approved, guildId, threadId, claimId } = button;
      const repo = requireThreadRepo(bot, guildId);
      const claim = await loadReviewableClaim(interaction, bot, repo, button);
      let thread: ThreadChannel | undefined;
      if (approved) {
        thread = await approvalThread(bot, button, claim);
        if (thread === undefined) {
          await interaction.editReply({
            content: bot.t('replies:settings.feature_disabled', {
              feature: bot.t('replies:settings.feature.thread_management'),
            }),
          });
          return;
        }
      }
      const reviewedAt = Date.now();
      const decided = unwrap(
        await repo.decideClaim(
          bot.clientId,
          threadId,
          claimId,
          interaction.user.id,
          interaction.channelId,
          interaction.message.id,
          approved,
          reviewedAt,
        ),
      );
      if (!decided) throw new ThreadManagementError('claim_already_reviewed');
      // The successful CAS is authoritative; notification work must not turn a
      // committed decision into a reported failure if a later database read fails.
      const updated: ThreadClaim = {
        ...claim,
        status: approved ? 'approved' : 'rejected',
        reviewed_by: interaction.user.id,
        reviewed_at: reviewedAt,
      };
      await refreshReviewerCards(bot, button, updated);
      await interaction.editReply({
        content: bot.t(`replies:thread_moderation.claim_${approved ? 'approved' : 'rejected'}`),
        allowedMentions: { parse: [] },
      });
      await notifyClaimApplicant(bot, guildId, threadId, claim.applicant_id, approved, thread);
    } catch (error) {
      await threadManagementFailure(interaction, bot, error);
    }
  }
}
