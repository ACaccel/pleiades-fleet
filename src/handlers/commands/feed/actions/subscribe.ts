/** `/feed subscribe` opens a platform-specific draft; saving performs the write. */
import type { ChatInputCommandInteraction } from 'discord.js';
import { MessageFlags } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';
import { getOptionalString, getRequiredString } from '../../../../infra/discord/options';
import {
  SUPPORTED_FEED_PLATFORMS,
  feedAccountRefusal,
  parseFeedAccounts,
} from '../../../../infra/social-feed';
import {
  openFeedSubscriptionPanel,
  reportFeedPanelError,
} from '../../../feed-shared/panel/interaction';

export default class FeedSubscribeAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [
      {
        name: 'platform',
        required: true,
        choices: SUPPORTED_FEED_PLATFORMS.map((value) => ({ value })),
      },
      { name: 'target', required: true },
    ],
    channel: [{ name: 'channel', required: false }],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const t = bot.t;
    try {
      const raw = getOptionalString(interaction, 'target');
      if (raw === undefined) {
        await interaction.editReply({ content: t('replies:feed.no_accounts') });
        return;
      }
      const platformId = getRequiredString(interaction, 'platform');
      const parsed = parseFeedAccounts(raw, platformId);
      if (parsed.kind !== 'accounts') {
        const [key, params] = feedAccountRefusal(parsed);
        await interaction.editReply({ content: t(key, params) });
        return;
      }
      await openFeedSubscriptionPanel(
        interaction,
        bot,
        platformId,
        parsed.accounts,
        interaction.options.getChannel('channel')?.id ?? interaction.channelId,
      );
    } catch (error) {
      await reportFeedPanelError(interaction, bot, error);
    }
  }
}
