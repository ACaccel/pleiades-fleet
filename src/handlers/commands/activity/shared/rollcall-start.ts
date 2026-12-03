import type { ChatInputCommandInteraction, ModalSubmitInteraction } from 'discord.js';
import type { BaseBot } from '@bot';

import { startRollCall } from '../../../../application/roll-call/roll-call';
import { scheduledDepsFromBot } from '../../../scheduled-deps';
import { resolveCallList, type CallRequest } from './rollcall-call-list';

/**
 * Resolve who to call and post the roll call in the invoking channel,
 * answering the already deferred, private reply. Shared by
 * `/activity rollcall` and the member/role form it opens.
 */
export const startRollCallFor = async (
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  bot: BaseBot,
  request: CallRequest,
  offsetMs: number | undefined,
): Promise<void> => {
  const t = bot.t;
  const guild = interaction.guild;
  const channel = interaction.channel;
  if (!guild || !channel?.isSendable()) {
    await interaction.editReply({ content: t('errors:command.channel_not_found') });
    return;
  }
  const list = await resolveCallList(bot, guild, interaction.user.id, request);
  if (list.status === 'refused') {
    await interaction.editReply({
      content: t(list.key, { persona: bot.personaName, ...list.params }),
    });
    return;
  }
  const outcome = await startRollCall(scheduledDepsFromBot(bot), {
    guild,
    channel,
    creatorId: interaction.user.id,
    targets: list.targets,
    persona: bot.personaName,
    ...(list.activityId === undefined ? {} : { activityId: list.activityId }),
    ...(offsetMs === undefined ? {} : { deadline: Date.now() + offsetMs }),
  });
  await interaction.editReply({
    content: outcome === 'started' ? t('replies:roll_call.sent') : t('errors:db.not_found'),
  });
};
