/**
 * The member form of `/thread ban` and `/thread allow`: without a `user`
 * option the action opens a user select of up to twenty members, and the
 * `thread_users` modal handler applies the choice.
 */
import {
  ComponentType,
  MessageFlags,
  ModalBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';

import { decodeId, encodeId } from '../../../../infra/discord/custom-id';
import { selectedIds, userSelectLabel } from '../../../../infra/discord/modal-select';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { canManageThread } from '../../../thread-shared/moderation-access';
import { executeThreadModeration, MAX_THREAD_USERS } from './moderation';

const THREAD_USERS_MODAL = 'thread_users';
const USERS_FIELD = 'users';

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
  if (user !== null) {
    await executeThreadModeration(interaction, bot, action === 'ban', [user.id]);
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
  await interaction.showModal(
    new ModalBuilder()
      .setCustomId(encodeId(THREAD_USERS_MODAL, action))
      .setTitle(bot.t(`replies:thread_moderation.modal_title_${action}`))
      .addLabelComponents(
        userSelectLabel({
          id: USERS_FIELD,
          label: bot.t('replies:thread_moderation.modal_users', { max: MAX_THREAD_USERS }),
          min: 1,
          max: MAX_THREAD_USERS,
        }),
      ),
  );
};

/** The submitted action and members; `undefined` for a forged form. */
export const readThreadUsersModal = (
  customId: string,
  fields: Parameters<typeof selectedIds>[0],
): { readonly action: ThreadUsersAction; readonly userIds: string[] } | undefined => {
  const [action] = decodeId(customId, THREAD_USERS_MODAL, 1) ?? [];
  if (action !== 'ban' && action !== 'allow') return undefined;
  const userIds = selectedIds(fields, USERS_FIELD, ComponentType.UserSelect, MAX_THREAD_USERS);
  return userIds === undefined ? undefined : { action, userIds };
};
