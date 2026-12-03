import type { ClientUser } from 'discord.js';
import type { BaseBot } from '@bot';

import { v2Edit } from '../../../infra/discord/v2';
import { buildHelpOverview } from './help-overview';
import type { HelpViewer } from './help-visibility';

/**
 * The overview reply, shared by `/help` and the ways back to it. `v2Edit`
 * clears `content` and `embeds`, so a legacy overview message that is
 * still on screen converts in place.
 */
export const helpOverviewPayload = (
  bot: BaseBot,
  botUser: ClientUser | null,
  viewer: HelpViewer,
): ReturnType<typeof v2Edit> =>
  v2Edit(
    buildHelpOverview(bot.commandHandlers, bot.translator, {
      ...viewer,
      botName: botUser?.username ?? '',
      botAvatarUrl: botUser?.displayAvatarURL(),
    }),
  );
