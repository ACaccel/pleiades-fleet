/**
 * The member form of `/thread ban` and `/thread allow`: without a `user`
 * option the action opens a user select of up to twenty members, and the
 * `thread_users` modal handler applies the choice. The ban form also asks
 * for an optional ban length, prefilled from the `duration` option.
 */
import {
  ComponentType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type ModalSubmitFields,
} from 'discord.js';
import type { BaseBot } from '@bot';

import { decodeId, encodeId } from '../../../../infra/discord/custom-id';
import { selectedIds, userSelectLabel } from '../../../../infra/discord/modal-select';
import { getOptionalString } from '../../../../infra/discord/options';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { canManageThread } from '../../../thread-shared/moderation-access';
import { BAN_DURATION_MAX_LENGTH } from './ban-duration';
import { executeThreadModeration, MAX_THREAD_USERS } from './moderation';

const THREAD_USERS_MODAL = 'thread_users';
const USERS_FIELD = 'users';
const DURATION_FIELD = 'duration';

type ThreadUsersAction = 'ban' | 'allow';

/**
 * Apply the action to the `user` option, or open the form without one.
 * The form opens only for someone who may manage this thread; the submit
 * rechecks everything against the refreshed thread.
 */
export const runThreadUsersAction = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
  action: ThreadUsersAction,
): Promise<void> => {
  const user = interaction.options.getUser('user');
  const duration = action === 'ban' ? (getOptionalString(interaction, 'duration') ?? '') : '';
  if (user !== null) {
    await executeThreadModeration(interaction, bot, action === 'ban', [user.id], duration);
    return;
  }
  const thread = interaction.channel;
  let refusal: string | undefined;
  try {
    refusal = !bot.threadModerationEnabled
      ? 'disabled'
      : interaction.guild === null || !thread?.isThread()
        ? 'thread_only'
        : !(await canManageThread(bot, interaction.guild.id, thread, interaction.user.id))
          ? 'forbidden'
          : undefined;
  } catch (error) {
    await replyForError(
      interaction,
      bot,
      error,
      'replies:thread_moderation.failed',
      interaction.guildId,
    );
    return;
  }
  if (refusal !== undefined) {
    await interaction.reply({
      content: bot.t(`replies:thread_moderation.${refusal}`),
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(encodeId(THREAD_USERS_MODAL, action))
    .setTitle(bot.t(`replies:thread_moderation.modal_title_${action}`))
    .addLabelComponents(
      userSelectLabel({
        id: USERS_FIELD,
        label: bot.t('replies:thread_moderation.modal_users', { max: MAX_THREAD_USERS }),
        min: 1,
        max: MAX_THREAD_USERS,
      }),
    );
  if (action === 'ban')
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel(bot.t('replies:thread_moderation.modal_duration'))
        .setDescription(bot.t('replies:thread_moderation.modal_duration_hint'))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(DURATION_FIELD)
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(BAN_DURATION_MAX_LENGTH)
            .setValue(duration.slice(0, BAN_DURATION_MAX_LENGTH)),
        ),
    );
  await interaction.showModal(modal);
};

interface ThreadUsersSubmission {
  readonly action: ThreadUsersAction;
  readonly userIds: string[];
  /** The typed ban length; empty for a permanent ban and for `allow`. */
  readonly duration: string;
}

/** The submitted action, members and ban length; `undefined` for a forged form. */
export const readThreadUsersModal = (
  customId: string,
  fields: Pick<ModalSubmitFields, 'fields' | 'getTextInputValue'>,
): ThreadUsersSubmission | undefined => {
  const [action] = decodeId(customId, THREAD_USERS_MODAL, 1) ?? [];
  if (action !== 'ban' && action !== 'allow') return undefined;
  const userIds = selectedIds(fields, USERS_FIELD, ComponentType.UserSelect, MAX_THREAD_USERS);
  if (userIds === undefined) return undefined;
  if (action === 'allow') return { action, userIds, duration: '' };
  try {
    return { action, userIds, duration: fields.getTextInputValue(DURATION_FIELD) };
  } catch {
    // The ban form always carries the field; a submission without it was not built here.
    return undefined;
  }
};
