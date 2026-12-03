/**
 * The steps of reviewing a thread claim from a reviewer's DM card:
 * reading the button, checking the claim can still be decided by this
 * presser, checking an approval still fits the thread, and redrawing every
 * reviewer's card once the decision is stored.
 */
import type { ButtonInteraction, ThreadChannel } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import { logError } from '@core/logger';
import { ancestorChannelIdsOf } from '../../../infra/discord';
import { v2Edit } from '../../../infra/discord/v2';
import type {
  ThreadClaim,
  ThreadModerationRepo,
} from '../../../persistence/repositories/thread-moderation.repo';
import { buildThreadClaimCard } from '../../thread-shared/claim-view';
import { canReviewClaim } from '../../thread-shared/claim-reviewers';
import {
  assertThreadApplicant,
  resolveManagedThread,
  ThreadManagementError,
} from '../../thread-shared/management-common';

interface ClaimButton {
  readonly approved: boolean;
  readonly guildId: string;
  readonly threadId: string;
  readonly claimId: string;
}

const ID = /^thread_claim\|(approve|reject)\|(\d{17,20})\|(\d{17,20})\|([a-f0-9]{24})$/;

/** The decision a DM card's button carries; a card pressed anywhere but a DM is stale. */
export const readClaimButton = (interaction: ButtonInteraction, bot: BaseBot): ClaimButton => {
  const [, action, guildId, threadId, claimId] = ID.exec(interaction.customId) ?? [];
  if (
    !guildId ||
    !threadId ||
    !claimId ||
    interaction.guildId !== null ||
    interaction.message.author.id !== bot.clientId
  )
    throw new ThreadManagementError('claim_stale');
  return { approved: action === 'approve', guildId, threadId, claimId };
};

/**
 * The claim, if this card was delivered to the presser, they still review
 * the server's claims, and it is pending, unexpired and fully delivered.
 */
export const loadReviewableClaim = async (
  interaction: ButtonInteraction,
  bot: BaseBot,
  repo: ThreadModerationRepo,
  { guildId, threadId, claimId }: ClaimButton,
): Promise<ThreadClaim> => {
  const claim = unwrap(await repo.findClaim(bot.clientId, threadId, claimId));
  const delivered = claim?.notices.some(
    (notice) =>
      notice.admin_id === interaction.user.id &&
      notice.channel_id === interaction.channelId &&
      notice.message_id === interaction.message.id,
  );
  if (!claim || !delivered) throw new ThreadManagementError('claim_stale');
  // Holding a delivered card is not enough: the presser must still be a reviewer.
  if (!(await canReviewClaim(bot, guildId, interaction.user.id)))
    throw new ThreadManagementError('claim_reviewer_only');
  if (claim.status !== 'pending') throw new ThreadManagementError('claim_already_reviewed');
  if (claim.expires_at <= Date.now()) throw new ThreadManagementError('claim_expired');
  if (!claim.delivery_completed_at) throw new ThreadManagementError('claim_delivering');
  return claim;
};

/**
 * The thread an approval applies to, or `undefined` when thread management
 * is switched off there. Throws when the thread changed owner or the
 * applicant can no longer manage it.
 */
export const approvalThread = async (
  bot: BaseBot,
  { guildId, threadId }: ClaimButton,
  claim: ThreadClaim,
): Promise<ThreadChannel | undefined> => {
  const guild = await bot.client.guilds.fetch(guildId);
  const thread = await resolveManagedThread(guild, threadId);
  const scope = thread.parentId
    ? [
        thread.parentId,
        ...ancestorChannelIdsOf(guild.channels.cache.get(thread.parentId), guild.channels.cache),
      ]
    : [];
  if (
    bot.guildSettings &&
    !bot.guildSettings.isEnabled(guildId, 'thread_management', thread.id, scope)
  )
    return undefined;
  if (thread.ownerId !== claim.owner_id) throw new ThreadManagementError('claim_owner_changed');
  await assertThreadApplicant(thread, claim.applicant_id);
  return thread;
};

/**
 * Redraws every reviewer's card with the decision. Best effort: the stored
 * decision is authoritative, so a card that cannot be edited is only logged.
 */
export const refreshReviewerCards = async (
  bot: BaseBot,
  { guildId, threadId }: ClaimButton,
  decided: ThreadClaim,
): Promise<void> => {
  const changes = await Promise.allSettled(
    decided.notices.map(async (notice) => {
      const admin = await bot.client.users.fetch(notice.admin_id);
      const channel = await admin.createDM();
      if (channel.id !== notice.channel_id) throw new Error('Thread claim DM binding changed');
      const message = await channel.messages.fetch(notice.message_id);
      await message.edit(v2Edit([buildThreadClaimCard(bot, guildId, threadId, decided, false)]));
    }),
  );
  for (const result of changes)
    if (result.status === 'rejected') logError(bot.logger, guildId, result.reason);
};
