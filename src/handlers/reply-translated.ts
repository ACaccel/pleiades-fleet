/**
 * Shared "translate then ephemeral reply" helper used by every
 * dispatcher (commands / buttons / modals / select-menus):
 *
 *   1. Resolve the i18n key via the bot's Translator.
 *   2. Always `await` the resulting promise so a `followUp` fallback
 *      can detect already-replied state (the handler-boundary contract).
 *
 * Returns `Promise<void>` rather than the discord.js `InteractionResponse`
 * because no call site uses the return value.
 */
import type { ContextMenuCommandInteraction, RepliableInteraction } from 'discord.js';
import { MessageFlags } from 'discord.js';
import type { Translator } from '../core/i18n';

/**
 * `executeCommand` is typed against the abstract
 * `ContextMenuCommandInteraction` base class (Chat + ContextMenu),
 * which is wider than the concrete `User|Message` subclasses that
 * `RepliableInteraction` lists. The base lacks `targetUser` /
 * `targetMember` so structural assignability fails. Widen the helper
 * to accept either form — every value at runtime carries `.reply(...)`.
 */
type DispatcherInteraction = RepliableInteraction | ContextMenuCommandInteraction;

export const replyTranslated = async (
  interaction: DispatcherInteraction,
  translator: Translator,
  key: string,
  params?: Record<string, string | number>,
): Promise<void> => {
  await interaction.reply({ content: translator.t(key, params), flags: MessageFlags.Ephemeral });
};
