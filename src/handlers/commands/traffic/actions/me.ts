import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { RANK_ROW_LIMIT } from '../shared/dashboard';
import { trafficCommandOptions, type TrafficOptionSpec } from '../shared/options';
import { buildPersonReport } from '../shared/person-report';
import { runTrafficAction } from '../shared/run';

const OPTIONS: TrafficOptionSpec = { defaultRange: '7d', maxTopN: RANK_ROW_LIMIT };

/**
 * `/traffic me` — the invoker's own activity in the channels they may see:
 * counts, rank and share, active days, reactions, command use, conversation
 * partners, channel distribution, and a personal heat map.
 */
export default class TrafficMeAction implements CommandAction {
  public readonly options: CommandOptions = trafficCommandOptions(OPTIONS);

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await runTrafficAction(interaction, bot, {
      options: OPTIONS,
      scope: 'visible',
      build: (context) =>
        buildPersonReport(context, {
          id: context.member.id,
          displayName: context.member.displayName,
        }),
    });
  }
}
