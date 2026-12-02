import type { ClientUser } from 'discord.js';
import type { BaseBot } from '@bot';

import { v2Edit } from '../../../infra/discord/v2';
import { buildHelpOverview } from './help-overview';

/**
 * The overview reply, shared by `/help` and the ways back to it. `v2Edit`
 * clears `content` and `embeds`, so a legacy overview message that is
 * still on screen converts in place.
 */
export const helpOverviewPayload = (
  bot: BaseBot,
  botUser: ClientUser | null,
  isAdmin: boolean,
): ReturnType<typeof v2Edit> =>
  v2Edit(
    buildHelpOverview(bot.commandHandlers, bot.translator, {
      isAdmin,
      botName: botUser?.username ?? '',
      botAvatarUrl: botUser?.displayAvatarURL(),
      intro: bot.helpMessage,
    }),
  );
