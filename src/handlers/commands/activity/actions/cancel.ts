import {
  MessageFlags,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions, CommandSuggestions } from '../../command';

import { cancelActivity } from '../../../../application/activity/activity';
import { requireGuildRepos } from '../../../require-guild-repos';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { getRequiredString } from '../../../../infra/discord/options';
import { canManageActivity } from '../shared/authority';
import { buildActivityDepsFromBot } from '../shared/deps-from-bot';
import { visibleActivities } from '../shared/visible';

/** `/activity cancel`: its creator or a manager cancels an activity picked by name. */
export default class ActivityCancelAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [{ name: 'activity', required: true, autocomplete: true }],
  };

  /** Activities the member can see and cancel, matching what they typed. */
  public autocomplete = async (
    interaction: AutocompleteInteraction,
    bot: BaseBot,
  ): Promise<CommandSuggestions> => {
    const guild = interaction.guild;
    const repos = guild ? bot.getRepos(guild.id) : undefined;
    if (!guild || !repos) return [];
    const result = await repos.activity.listAll();
    if (!result.ok) return [];
    const typed = interaction.options.getFocused().toLowerCase();
    return visibleActivities(guild, interaction.user.id, result.value)
      .filter((doc) => doc.status !== 'cancelled')
      .filter((doc) => canManageActivity(interaction, bot, doc.creator_id))
      .filter((doc) => doc.title.toLowerCase().includes(typed))
      .map((doc) => ({ name: doc.title, value: doc.activity_id }));
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const t = (key: string): string => bot.t(`replies:activity.${key}`);
    try {
      const repos = await requireGuildRepos(bot, interaction);
      const guild = interaction.guild;
      if (repos === null || guild === null) return;
      const activityId = getRequiredString(interaction, 'activity');
      const found = await repos.activity.findByActivityId(activityId);
      if (!found.ok) throw found.error;
      const doc = found.value;
      if (!doc || visibleActivities(guild, interaction.user.id, [doc]).length === 0) {
        await interaction.editReply({ content: t('not_found') });
        return;
      }
      if (!canManageActivity(interaction, bot, doc.creator_id)) {
        await interaction.editReply({ content: t('manage_forbidden') });
        return;
      }
      const cancelled = await cancelActivity(buildActivityDepsFromBot(bot), guild.id, activityId);
      await interaction.editReply({ content: t(cancelled ? 'cancelled' : 'not_open') });
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:activity.failed', interaction.guildId);
    }
  }
}
