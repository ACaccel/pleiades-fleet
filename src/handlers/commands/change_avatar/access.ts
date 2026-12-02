import { PermissionFlagsBits, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';

/**
 * Whether the invoker may switch the bot's persona: bot admins and members
 * with Manage Server (which includes the owner and administrators). The
 * avatar is account-wide, so the command's registered default permission
 * is not enough; guild admins can override it in Server Settings.
 */
export const canChangePersona = (
  interaction: Pick<ChatInputCommandInteraction, 'user' | 'memberPermissions'>,
  bot: Pick<BaseBot, 'isAdmin'>,
): boolean =>
  bot.isAdmin(interaction.user.id) ||
  interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) === true;
