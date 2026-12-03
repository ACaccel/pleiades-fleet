/** Who is reading `/help` and which automatic features they read about. */
import { PermissionFlagsBits, type Interaction } from 'discord.js';
import type { BaseBot } from '@bot';

import { resolveHelpFeatures } from './help-features';
import type { HelpViewer } from './help-visibility';

/**
 * The viewer of an interaction. Bot admins and members who may manage the
 * server also see automatic features the server has turned off, so they
 * know what `/settings` can turn on.
 */
export const helpViewerOf = (
  bot: BaseBot,
  interaction: Pick<Interaction, 'user' | 'guildId' | 'memberPermissions'>,
): HelpViewer => {
  const isAdmin = bot.isAdmin(interaction.user.id);
  const canManage =
    isAdmin || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) === true;
  return {
    isAdmin,
    features: resolveHelpFeatures({
      declared: bot.helpFeatures,
      settings: bot.guildSettings,
      guildId: interaction.guildId,
      galleryReader: bot.galleryReader !== undefined,
      canManage,
    }),
  };
};
