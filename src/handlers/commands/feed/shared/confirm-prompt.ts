/**
 * The prompt `/feed unsubscribe` shows before clearing a whole channel.
 *
 * Split out of the command because it is the one reply that is not an
 * answer but a question: it has to name the channel and the exact
 * number at stake, and it has to carry the two buttons that decide.
 *
 * The copy is deliberately blunt about being irreversible: this is the
 * last point at which a member can still say no.
 */
import { ButtonStyle, ContainerBuilder } from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { actionButton, buttonRow, textBlock, v2Edit } from '../../../../infra/discord/v2';
import {
  FEED_CLEAR_CANCEL_ID,
  FEED_CLEAR_CONFIRM_ID,
  encodeFeedClearCustomId,
  type FeedClearScope,
} from '../../../feed-shared/clear-custom-id';

/** What the member is being asked to confirm. */
interface ClearConfirmation extends FeedClearScope {
  /** Subscriptions the channel held when the count was taken. */
  readonly count: number;
  /** `<#id>` for the target channel. */
  readonly mention: string;
}

/**
 * The full `editReply` payload for the confirmation prompt: a warning
 * container whose answer replaces it in place. Danger on the destructive
 * button and Secondary on the way out, so the colour carries the same
 * warning the copy does.
 */
export const buildClearConfirmation = (
  confirmation: ClearConfirmation,
  t: BoundTranslate,
): ReturnType<typeof v2Edit> => {
  const scope = { channelId: confirmation.channelId, invokerId: confirmation.invokerId };
  return v2Edit([
    new ContainerBuilder()
      .setAccentColor(EMBED_COLORS.warning)
      .addTextDisplayComponents(
        textBlock(
          t('replies:feed.clear_confirm', {
            channel: confirmation.mention,
            count: confirmation.count,
          }),
        ),
      )
      .addActionRowComponents(
        buttonRow(
          actionButton(
            encodeFeedClearCustomId(FEED_CLEAR_CONFIRM_ID, scope),
            t('replies:feed.clear_confirm_label'),
            ButtonStyle.Danger,
          ),
          actionButton(
            encodeFeedClearCustomId(FEED_CLEAR_CANCEL_ID, scope),
            t('replies:feed.clear_cancel_label'),
          ),
        ),
      ),
  ]);
};
