import { PermissionFlagsBits, type RepliableInteraction } from 'discord.js';
import type { BaseBot } from '@bot';

/**
 * Whether the requester may delete an auto-reply added by `createdBy`:
 * its author, a member who manages messages, or a bot admin. Pairs added
 * before authors were recorded need a manager.
 */
export const canDeleteReply = (
  interaction: Pick<RepliableInteraction, 'user' | 'memberPermissions'>,
  bot: Pick<BaseBot, 'isAdmin'>,
  createdBy: string | null | undefined,
): boolean =>
  (createdBy !== undefined && createdBy !== null && createdBy === interaction.user.id) ||
  bot.isAdmin(interaction.user.id) ||
  interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages) === true;

/**
 * Whether the requester is exempt from the per-member cap on added replies:
 * a bot admin or a member who manages messages.
 */
export const isReplyCapExempt = (
  interaction: Pick<RepliableInteraction, 'user' | 'memberPermissions'>,
  bot: Pick<BaseBot, 'isAdmin'>,
): boolean =>
  bot.isAdmin(interaction.user.id) ||
  interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages) === true;
