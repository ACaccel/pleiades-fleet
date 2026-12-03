import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { STICKER_DEFAULT_CARDS, STICKER_RANK_LIMIT } from '../shared/dashboard';
import { readChoice, trafficCommandOptions, type TrafficOptionSpec } from '../shared/options';
import { runTrafficAction } from '../shared/run';
import { buildStickerReport } from '../shared/sticker-report';
import { USAGE_ORDERS } from '../shared/usage-ranking';

const OPTIONS: TrafficOptionSpec = {
  defaultRange: '30d',
  maxTopN: STICKER_RANK_LIMIT,
  defaultTopN: STICKER_DEFAULT_CARDS,
  adjustableTopN: true,
};

/**
 * `/traffic sticker` — use of the guild's stickers over every channel by
 * design (the reply names no channel). Unused stickers are listed so
 * `order: least` finds them.
 */
export default class TrafficStickerAction implements CommandAction {
  public readonly options: CommandOptions = trafficCommandOptions(OPTIONS, {
    string: [{ name: 'order', required: false, choices: USAGE_ORDERS.map((value) => ({ value })) }],
  });

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    const order = readChoice(interaction, 'order', USAGE_ORDERS, 'most');
    await runTrafficAction(interaction, bot, {
      options: OPTIONS,
      scope: 'all',
      build: (context) => buildStickerReport(context, order),
    });
  }
}
