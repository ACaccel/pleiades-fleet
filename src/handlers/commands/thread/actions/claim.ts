import { randomBytes } from 'node:crypto';
import { MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import type { CommandAction, CommandOptions } from '../../command';
import type { ThreadClaim } from '../../../../persistence/repositories/thread-moderation.repo';
import { canManageThread } from '../../../thread-shared/moderation-access';
import { claimReviewers, resolveClaimRecipients } from '../../../thread-shared/claim-reviewers';
import { deliverClaim } from '../shared/claim-delivery';
import {
  assertThreadApplicant,
  requireThreadRepo,
  resolveManagedThread,
  targetThreadId,
  ThreadManagementError,
  threadManagementFailure,
} from '../../../thread-shared/management-common';

/**
 * The thread, reason and reviewers of a valid claim: the applicant can
 * manage the thread but does not yet, it has an owner, and the reason fits.
 */
const readClaimRequest = async (interaction: ChatInputCommandInteraction, bot: BaseBot) => {
  if (!interaction.guild) throw new ThreadManagementError('thread_only');
  const repo = requireThreadRepo(bot, interaction.guild.id);
  const reviewers = claimReviewers(bot, interaction.guild.id);
  const thread = await resolveManagedThread(interaction.guild, targetThreadId(interaction));
  await assertThreadApplicant(thread, interaction.user.id);
  const ownerId = thread.ownerId;
  if (!ownerId) throw new ThreadManagementError('claim_owner_missing');
  if (await canManageThread(bot, interaction.guild.id, thread, interaction.user.id))
    throw new ThreadManagementError('manager_already');
  const reason = interaction.options.getString('reason', true).trim();
  if (!reason || reason.length > 1000) throw new ThreadManagementError('claim_reason_invalid');
  const recipients = await resolveClaimRecipients(
    interaction.guild,
    reviewers,
    interaction.user.id,
  );
  return { repo, thread, ownerId, reason, recipients };
};

export default class ThreadClaimAction implements CommandAction {
  public readonly options: CommandOptions = {
    channel: [{ name: 'thread', required: false }],
    string: [{ name: 'reason', required: true, minLength: 1, maxLength: 1000 }],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const { repo, thread, ownerId, reason, recipients } = await readClaimRequest(
        interaction,
        bot,
      );
      const now = Date.now();
      const claim: ThreadClaim = {
        id: randomBytes(12).toString('hex'),
        applicant_id: interaction.user.id,
        owner_id: ownerId,
        reason,
        requested_at: now,
        expires_at: now + 7 * 86400_000,
        status: 'pending',
        notices: [],
        review_scope: 'server',
      };
      const created = unwrap(await repo.createClaim(bot.clientId, thread.id, claim));
      if (created !== 'created') throw new ThreadManagementError(`claim_${created}`);
      await deliverClaim(bot, repo, thread, claim, recipients);
      await interaction.editReply({
        content: bot.t('replies:thread_moderation.claim_submitted'),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      await threadManagementFailure(interaction, bot, error);
    }
  }
}
