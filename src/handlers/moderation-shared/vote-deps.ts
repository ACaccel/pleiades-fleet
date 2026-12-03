/**
 * `BaseBot` -> {@link ModerationVoteDeps} bridge for the interaction path.
 * The recovery plugin builds the same bundle from its context.
 */
import type { BaseBot } from '@bot';

import type { ModerationVoteDeps } from '../../application/moderation-vote/deps';

export const buildModerationVoteDepsFromBot = (bot: BaseBot): ModerationVoteDeps => ({
  client: bot.client,
  botId: bot.clientId,
  registry: bot.guildRegistry,
  jobMap: bot.jobMap,
  cardRefresher: bot.cardRefresher,
  punishments: bot.memberPunishments,
  logger: bot.requireLogger(),
  translator: bot.translator,
  settings: bot.guildSettings,
  personaName: () => bot.personaName,
  isAdmin: (userId) => bot.isAdmin(userId),
  threadModerationEnabled: bot.threadModerationEnabled,
});
