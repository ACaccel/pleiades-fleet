import {
  MessageFlags,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions, CommandSuggestions } from '../../command';

import { parseDuration } from '@core/scheduling';
import { replyForError } from '../../../../infra/discord/reply-for-error';
import { getOptionalString } from '../../../../infra/discord/options';
import { visibleActivities } from '../shared/visible';
import type { CallRequest } from '../shared/rollcall-call-list';
import { buildRollCallModal } from '../shared/rollcall-modal';
import { startRollCallFor } from '../shared/rollcall-start';

/** Roll calls stay open between one minute and a day. */
const MIN_DEADLINE_MS = 60_000;
const MAX_DEADLINE_MS = 24 * 60 * 60_000;

/** The `deadline` option as an offset; `undefined` without one, `null` when invalid. */
const deadlineOffset = (raw: string | undefined): number | undefined | null => {
  if (raw === undefined) return undefined;
  const offset = parseDuration(raw.trim());
  return offset === null || offset < MIN_DEADLINE_MS || offset > MAX_DEADLINE_MS ? null : offset;
};

/** The targets the options name, or `undefined` to pick them in the form. */
const requestOf = (interaction: ChatInputCommandInteraction): CallRequest | undefined => {
  const activityId = getOptionalString(interaction, 'activity');
  if (activityId !== undefined) return { activityId };
  const roleId = getOptionalString(interaction, 'role');
  const userId = getOptionalString(interaction, 'user');
  if (roleId === undefined && userId === undefined) return undefined;
  return {
    userIds: userId === undefined ? [] : [userId],
    roleIds: roleId === undefined ? [] : [roleId],
  };
};

/**
 * `/activity rollcall`: call an activity's participants, one member or one
 * role at once, or, without any of them, pick up to 25 members and 25
 * roles in a form.
 */
export default class ActivityRollCallAction implements CommandAction {
  public readonly options: CommandOptions = {
    role: [{ name: 'role', required: false }],
    user: [{ name: 'user', required: false }],
    string: [
      { name: 'activity', required: false, autocomplete: true },
      { name: 'deadline', required: false, maxLength: 10 },
    ],
  };

  /** Activities in channels the member can see, newest first. */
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
      .filter((doc) => doc.status !== 'cancelled' && doc.title.toLowerCase().includes(typed))
      .sort((a, b) => b.expired_at - a.expired_at)
      .map((doc) => ({ name: doc.title, value: doc.activity_id }));
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    try {
      const offset = deadlineOffset(getOptionalString(interaction, 'deadline'));
      if (offset === null) {
        await interaction.reply({
          content: bot.t('replies:roll_call.invalid_deadline'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const request = requestOf(interaction);
      if (request === undefined) {
        await interaction.showModal(buildRollCallModal(bot.t, offset));
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await startRollCallFor(interaction, bot, request, offset);
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:roll_call.failed', interaction.guildId);
    }
  }
}
