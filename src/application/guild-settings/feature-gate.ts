import type { Interaction } from 'discord.js';
import { ENTERTAINMENT_COMMANDS, type GuildFeature } from '../../core/guild-settings';
import { customIdPrefix, decodeId } from '../../infra/discord/custom-id';
import { entertainmentCommandName } from './entertainment';

/** Features of top-level command names, context menu IDs and modal ID prefixes. */
const commandFeatures: Readonly<Record<string, GuildFeature>> = {
  ...Object.fromEntries(
    ENTERTAINMENT_COMMANDS.map((command) => [
      entertainmentCommandName(command),
      'entertainment' as const,
    ]),
  ),
  vote: 'moderation_vote',
  talk: 'talk',
  traffic: 'reports',
  // Modal IDs.
  activity_create: 'activities',
  giveaway_create: 'giveaways',
  role_panel: 'role_panels',
  rollcall_targets: 'roll_call',
};

/** Creation gates preserve participation, closure, unblock and expiry paths. */
export const featureForInteraction = (
  interaction: Interaction,
  commandId?: string,
): GuildFeature | undefined => {
  if (interaction.isChatInputCommand() || interaction.isAutocomplete()) {
    const command = commandId ?? interaction.commandName;
    const action = interaction.options.getSubcommand(false);
    const group = interaction.options.getSubcommandGroup(false);
    if (command === 'activity') {
      if (action === 'create') return 'activities';
      if (action === 'rollcall') return 'roll_call';
      return undefined;
    }
    if (command === 'level') return action === 'detail' ? 'reports' : undefined;
    if (command === 'reply') return action === 'add' ? 'auto_reply' : undefined;
    if (command === 'giveaway') return action === 'create' ? 'giveaways' : undefined;
    if (command === 'announce') return action === 'create' ? 'announcements' : undefined;
    if (command === 'role') {
      if (group === 'temp') return action === 'create' ? 'temp_roles' : undefined;
      return action === 'panel' ? 'role_panels' : undefined;
    }
    if (command === 'thread') {
      if (action === 'ban' || action === 'claim' || (group === 'manager' && action === 'add'))
        return 'thread_management';
      if (action === 'voteban') return 'thread_vote';
      return undefined;
    }
    return commandFeatures[command];
  }
  if (interaction.isContextMenuCommand()) return commandId ? commandFeatures[commandId] : undefined;
  if (interaction.isModalSubmit()) {
    if (decodeId(interaction.customId, 'thread_users', 1)?.[0] === 'ban')
      return 'thread_management';
    return commandFeatures[customIdPrefix(interaction.customId)];
  }
  if (interaction.isButton()) {
    const handler = customIdPrefix(interaction.customId);
    if (handler === 'level_page') return 'reports';
    if (decodeId(interaction.customId, 'activity', 1)?.[0] === 'rollcall') return 'roll_call';
    if (handler === 'thread_claim') return 'thread_management';
  }
  return undefined;
};
