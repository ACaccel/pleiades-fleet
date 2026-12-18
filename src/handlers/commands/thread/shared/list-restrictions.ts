import type { ChatInputCommandInteraction, ModalSubmitInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { buildThreadListReply } from '../../../thread-shared/list-view';

/** Answer a deferred `/thread list` with the first page of the thread's bans. */
export const listThreadRestrictions = async (
  interaction: ChatInputCommandInteraction | ModalSubmitInteraction,
  bot: BaseBot,
  guildId: string,
  threadId: string,
): Promise<void> => {
  const reply = async (content: string): Promise<void> => {
    await interaction.editReply({ content, allowedMentions: { parse: [] } });
  };
  const repos = bot.getRepos(guildId);
  if (!repos) {
    await reply(bot.t('replies:thread_moderation.unavailable'));
    return;
  }
  const result = await repos.threadModeration.listBlocked(bot.clientId, threadId, Date.now());
  if (!result.ok) throw result.error;
  await interaction.editReply(
    buildThreadListReply(bot, threadId, interaction.user.id, result.value, 1),
  );
};
