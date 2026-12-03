import { ButtonBuilder, ButtonStyle, ContainerBuilder, escapeMarkdown } from 'discord.js';
import type { ThreadChannel } from 'discord.js';
import type { BaseBot } from '@bot';
import { logError } from '@core/logger';
import type { ThreadClaim } from '../../persistence/repositories/thread-moderation.repo';
import { encodeId } from '../../infra/discord/custom-id';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import { buttonRow, divider, textBlock } from '../../infra/discord/v2';

const CLAIM_COLORS: Readonly<Record<ThreadClaim['status'] | 'expired', number>> = {
  pending: EMBED_COLORS.warning,
  approved: EMBED_COLORS.success,
  rejected: EMBED_COLORS.neutral,
  delivery_failed: EMBED_COLORS.error,
  expired: EMBED_COLORS.neutral,
};

const discordTime = (at: number, style: 'f' | 'R'): string =>
  `<t:${Math.floor(at / 1000)}:${style}>`;

/**
 * The DM review card for a thread management request, as a Components V2
 * container with Approve / Reject inside it. Send it with `v2Message` and
 * edit it with `v2Edit`, which also converts a card delivered as an embed
 * before the V2 layout; its mentions never ping.
 */
export const buildThreadClaimCard = (
  bot: BaseBot,
  guildId: string,
  threadId: string,
  claim: ThreadClaim,
  enabled: boolean,
): ContainerBuilder => {
  const t = (key: string) => bot.t(`replies:thread_moderation.${key}`);
  const expired = claim.expires_at <= Date.now();
  const pending = claim.status === 'pending' && !expired;
  const status = expired && claim.status === 'pending' ? 'expired' : claim.status;
  const facts = [
    `**${t('claim_status')}** ${t(`claim_status_${status}`)}`,
    `**${t('claim_applicant')}** <@${claim.applicant_id}> (\`${claim.applicant_id}\`)`,
    `**${t('claim_owner')}** <@${claim.owner_id}> (\`${claim.owner_id}\`)`,
    `**${t('claim_expires')}** ${discordTime(claim.expires_at, 'f')} (${discordTime(claim.expires_at, 'R')})`,
    ...(claim.reviewed_by ? [`**${t('claim_reviewer')}** <@${claim.reviewed_by}>`] : []),
  ];
  return new ContainerBuilder()
    .setAccentColor(CLAIM_COLORS[status])
    .addTextDisplayComponents(
      textBlock(`### ${t('claim_title')}`, `https://discord.com/channels/${guildId}/${threadId}`),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(`**${t('claim_reason')}**`, escapeMarkdown(claim.reason)))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(...facts))
    .addActionRowComponents(
      buttonRow(
        new ButtonBuilder()
          .setCustomId(encodeId('thread_claim', 'approve', guildId, threadId, claim.id))
          .setLabel(t('claim_approve'))
          .setStyle(ButtonStyle.Success)
          .setDisabled(!enabled || !pending),
        new ButtonBuilder()
          .setCustomId(encodeId('thread_claim', 'reject', guildId, threadId, claim.id))
          .setLabel(t('claim_reject'))
          .setStyle(ButtonStyle.Danger)
          .setDisabled(!enabled || !pending),
      ),
    )
    .addTextDisplayComponents(
      textBlock(
        `-# ${bot.t('replies:thread_moderation.claim_requested', { time: discordTime(claim.requested_at, 'f') })}`,
      ),
    );
};

/** Best-effort: a committed decision stands even if the applicant cannot be reached. */
export const notifyClaimApplicant = async (
  bot: BaseBot,
  guildId: string,
  threadId: string,
  applicantId: string,
  approved: boolean,
  thread: ThreadChannel | undefined,
): Promise<void> => {
  const notice = bot.t(
    `replies:thread_moderation.claim_applicant_${approved ? 'approved' : 'rejected'}`,
  );
  try {
    const applicant = await bot.client.users.fetch(applicantId);
    await applicant.send({
      content: `${notice}\nhttps://discord.com/channels/${guildId}/${threadId}`,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logError(bot.logger, guildId, error);
    // Only approvals fall back to a public mention; rejections stay private.
    if (!approved || !thread) return;
    try {
      await thread.send({
        content: `<@${applicantId}> ${notice}`,
        allowedMentions: { users: [applicantId] },
      });
    } catch (fallbackError) {
      logError(bot.logger, guildId, fallbackError);
    }
  }
};
