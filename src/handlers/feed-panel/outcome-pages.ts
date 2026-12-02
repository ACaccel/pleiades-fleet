/**
 * Delivery of the save outcome pages as V2 notices.
 *
 * The first page replaces the editor; the rest follow privately. Each page
 * is isolated as in `sendPagedEphemeralReply`: a page that fails is logged
 * and skipped, the others still go out, and the gap is reported with one
 * more follow-up. Nothing here edits text onto the V2 message.
 */
import { MessageFlags } from 'discord.js';
import { logError, logSystem, ops, type Logger } from '../../core/logger';
import { noticeContainer, v2Edit, v2Message } from '../../infra/discord/v2';
import type { PanelInteraction } from './context';

interface OutcomeDelivery {
  readonly logger: Logger | undefined;
  /** Text appended as a follow-up when pages could not be sent. */
  readonly partialNotice: (failedCount: number) => string;
}

/** @returns how many pages failed to send. */
export const sendFeedOutcomePages = async (
  interaction: PanelInteraction,
  pages: readonly string[],
  deps: OutcomeDelivery,
): Promise<number> => {
  const [first, ...rest] = pages;
  if (first === undefined) return 0;
  let failed = 0;
  const failure = (error: unknown, index: number): void => {
    failed += 1;
    logError(deps.logger, interaction.guildId, error);
    logSystem(deps.logger, ops.router.pageSendFailed(index, pages.length));
  };
  try {
    await interaction.editReply(v2Edit([noticeContainer('info', first)]));
  } catch (error) {
    failure(error, 0);
  }
  for (const [index, page] of rest.entries()) {
    try {
      await interaction.followUp({
        ...v2Message([noticeContainer('info', page)]),
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (error) {
      failure(error, index + 1);
    }
  }
  if (failed > 0) {
    try {
      await interaction.followUp({
        content: deps.partialNotice(failed),
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      logError(deps.logger, interaction.guildId, error);
    }
  }
  return failed;
};
