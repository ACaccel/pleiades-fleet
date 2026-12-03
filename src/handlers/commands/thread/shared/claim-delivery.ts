/**
 * Delivering a new thread claim to its reviewers' DMs: send a disabled card
 * to each, bind the delivered cards to the claim, then enable them. A
 * delivery that reaches nobody, or cannot be bound, marks the claim failed
 * and turns every sent card into a failure notice.
 */
import type { Message, ThreadChannel } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import { logError } from '@core/logger';
import { v2Edit, v2Message } from '../../../../infra/discord/v2';
import type {
  ThreadClaim,
  ThreadModerationRepo,
} from '../../../../persistence/repositories/thread-moderation.repo';
import { buildThreadClaimCard } from '../../../thread-shared/claim-view';
import { ThreadManagementError } from '../../../thread-shared/management-common';

interface SentCard {
  readonly reviewerId: string;
  readonly message: Message;
}

const failDelivery = (): never => {
  throw new ThreadManagementError('claim_delivery_failed');
};

/** A disabled card to each reviewer that accepts DMs; failures are logged. */
const sendCards = async (
  bot: BaseBot,
  thread: ThreadChannel,
  claim: ThreadClaim,
  recipients: readonly string[],
  sent: SentCard[],
): Promise<void> => {
  const deliveries = await Promise.allSettled(
    recipients.map(async (reviewerId) => {
      const reviewer = await bot.client.users.fetch(reviewerId);
      const card = buildThreadClaimCard(bot, thread.guildId, thread.id, claim, false);
      return { reviewerId, message: await reviewer.send(v2Message([card])) };
    }),
  );
  for (const delivery of deliveries) {
    if (delivery.status === 'fulfilled') sent.push(delivery.value);
    else logError(bot.logger, thread.guildId, delivery.reason);
  }
};

/** Bind the sent cards to the claim and enable them; at least one must enable. */
const activateCards = async (
  bot: BaseBot,
  repo: ThreadModerationRepo,
  thread: ThreadChannel,
  claim: ThreadClaim,
  sent: readonly SentCard[],
): Promise<void> => {
  // `admin_id` predates configurable reviewers; it holds the card's recipient.
  const notices = sent.map(({ reviewerId, message }) => ({
    admin_id: reviewerId,
    channel_id: message.channelId,
    message_id: message.id,
  }));
  if (!unwrap(await repo.bindClaimNotices(bot.clientId, thread.id, claim.id, notices)))
    failDelivery();
  const card = buildThreadClaimCard(bot, thread.guildId, thread.id, { ...claim, notices }, true);
  const enabled = await Promise.allSettled(sent.map(({ message }) => message.edit(v2Edit([card]))));
  for (const result of enabled)
    if (result.status === 'rejected') logError(bot.logger, thread.guildId, result.reason);
  if (!enabled.some((result) => result.status === 'fulfilled')) failDelivery();
  if (!unwrap(await repo.completeClaimDelivery(bot.clientId, thread.id, claim.id, Date.now())))
    failDelivery();
};

/** Deliver `claim`; on failure, mark it failed, retire the sent cards and rethrow. */
export const deliverClaim = async (
  bot: BaseBot,
  repo: ThreadModerationRepo,
  thread: ThreadChannel,
  claim: ThreadClaim,
  recipients: readonly string[],
): Promise<void> => {
  const sent: SentCard[] = [];
  try {
    await sendCards(bot, thread, claim, recipients, sent);
    if (!sent.length) failDelivery();
    await activateCards(bot, repo, thread, claim, sent);
  } catch (error) {
    try {
      unwrap(await repo.failClaimDelivery(bot.clientId, thread.id, claim.id));
    } catch (failure) {
      logError(bot.logger, thread.guildId, failure);
    }
    // Disabled cards cannot authorize an unbound or failed delivery; a V2
    // message cannot be emptied, so each shows the failure instead.
    const failed: ThreadClaim = { ...claim, status: 'delivery_failed' };
    const card = buildThreadClaimCard(bot, thread.guildId, thread.id, failed, false);
    await Promise.allSettled(sent.map(({ message }) => message.edit(v2Edit([card]))));
    throw error;
  }
};
