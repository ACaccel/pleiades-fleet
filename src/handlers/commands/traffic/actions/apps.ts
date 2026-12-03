import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { buildAppsReport } from '../shared/apps-report';
import { APP_RANK_LIMIT } from '../shared/dashboard';
import { trafficCommandOptions, type TrafficOptionSpec } from '../shared/options';
import { runTrafficAction } from '../shared/run';

/** `top_n` sizes the app ranking; the member ranking is always a top 5. */
const OPTIONS: TrafficOptionSpec = { defaultRange: '7d', maxTopN: APP_RANK_LIMIT };

/**
 * `/traffic apps` — command, component and modal use per application in the
 * channels the invoker may see, from interaction records. With `app`, one
 * application's types, trend and most active members.
 */
export default class TrafficAppsAction implements CommandAction {
  public readonly options: CommandOptions = trafficCommandOptions(OPTIONS, {
    user: [{ name: 'app', required: false }],
  });

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    const applicationId = interaction.options.getUser('app')?.id;
    await runTrafficAction(interaction, bot, {
      options: OPTIONS,
      scope: 'visible',
      build: (context) => buildAppsReport(context, applicationId),
    });
  }
}
