import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { RANK_ROW_LIMIT } from '../shared/dashboard';
import { trafficCommandOptions, type TrafficOptionSpec } from '../shared/options';
import { buildOverviewReport } from '../shared/overview-report';
import { runTrafficAction } from '../shared/run';

const OPTIONS: TrafficOptionSpec = { defaultRange: '7d', maxTopN: RANK_ROW_LIMIT };

/**
 * `/traffic overview` — the server's member activity in the channels the
 * invoker may see: headline counts with the change against the previous
 * period, retention, trend, interactions and content, member and channel
 * rankings, the weekday x hour heat map, and the top messages. `visibility`
 * sets both the reply audience and the channel-rank ceiling.
 */
export default class TrafficOverviewAction implements CommandAction {
  public readonly options: CommandOptions = trafficCommandOptions(OPTIONS);

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await runTrafficAction(interaction, bot, {
      options: OPTIONS,
      scope: 'visible',
      build: buildOverviewReport,
    });
  }
}
