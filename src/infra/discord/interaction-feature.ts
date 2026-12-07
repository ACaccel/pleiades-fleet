/**
 * Stable identifiers for the feature an interaction invokes.
 *
 * One id names one entry point across logs and usage counters, so it is
 * derived only from routing data (command path, custom-ID prefix) and never
 * from option values, member names or channel names.
 */
import type { BaseInteraction, ChatInputCommandInteraction } from 'discord.js';

import { customIdPrefix } from './custom-id';

/** Interaction families the router dispatches to a handler. */
type InteractionKind =
  | 'chat_input'
  | 'context_menu'
  | 'button'
  | 'string_select'
  | 'channel_select'
  | 'role_select'
  | 'modal';

/** An interaction feature id; see {@link describeInteraction} for the format. */
export type InteractionFeatureId = `${'cmd' | 'ctx' | 'btn' | 'select' | 'modal'}:${string}`;

/** What an interaction is and which feature it invokes. */
export interface InteractionFeature {
  readonly kind: InteractionKind;
  readonly feature: InteractionFeatureId;
}

/**
 * Full slash-command path as members type it: `/name`, `/name sub` or
 * `/name group sub`. Option values are never included.
 */
export const commandPath = (interaction: ChatInputCommandInteraction): string =>
  [
    `/${interaction.commandName}`,
    interaction.options.getSubcommandGroup(false),
    interaction.options.getSubcommand(false),
  ]
    .filter(Boolean)
    .join(' ');

const selectFeature = (kind: InteractionKind, customId: string): InteractionFeature => ({
  kind,
  feature: `select:${customIdPrefix(customId)}`,
});

/**
 * Classify an interaction and derive its feature id, or `undefined` for
 * interactions the router does not dispatch (autocomplete, user and
 * mentionable selects, pings).
 *
 * Feature id format, `<family>:<route>`:
 *
 * - `chat_input`: `cmd:<path>`, e.g. `cmd:/level detail`
 * - `context_menu`: `ctx:<name>`, e.g. `ctx:Get avatar`
 * - `button`: `btn:<prefix>`, e.g. `btn:giveaway`
 * - `string_select`, `channel_select`, `role_select`: `select:<prefix>`, e.g. `select:help`
 * - `modal`: `modal:<prefix>`, e.g. `modal:announce`
 *
 * `<path>` is {@link commandPath}; `<name>` is the registered command name;
 * `<prefix>` is the custom ID's routing segment ({@link customIdPrefix}),
 * which is the handler directory name. Ids are stable across releases as
 * long as command names and custom-ID prefixes are.
 */
export const describeInteraction = (
  interaction: BaseInteraction,
): InteractionFeature | undefined => {
  if (interaction.isChatInputCommand()) {
    return { kind: 'chat_input', feature: `cmd:${commandPath(interaction)}` };
  }
  if (interaction.isContextMenuCommand()) {
    return { kind: 'context_menu', feature: `ctx:${interaction.commandName}` };
  }
  if (interaction.isButton()) {
    return { kind: 'button', feature: `btn:${customIdPrefix(interaction.customId)}` };
  }
  if (interaction.isModalSubmit()) {
    return { kind: 'modal', feature: `modal:${customIdPrefix(interaction.customId)}` };
  }
  if (interaction.isStringSelectMenu()) return selectFeature('string_select', interaction.customId);
  if (interaction.isChannelSelectMenu()) {
    return selectFeature('channel_select', interaction.customId);
  }
  if (interaction.isRoleSelectMenu()) return selectFeature('role_select', interaction.customId);
  return undefined;
};
