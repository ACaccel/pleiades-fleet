/**
 * Validation and posting shared by `/role panel role:` and the role-select
 * form it opens without one. Every refusal is private; only the panel is
 * public, as the reply to the command or form.
 */
import {
  MessageFlags,
  type ChatInputCommandInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
  type Role,
} from 'discord.js';
import type { BaseBot } from '@bot';

import { canOfferRole, isSelfAssignableRole } from '../../../../infra/discord/self-assignable-role';
import { v2Message } from '../../../../infra/discord/v2';
import { MAX_PANEL_ROLES, buildRolePanels } from './panel-view';

type PanelInteraction = ChatInputCommandInteraction | ModalSubmitInteraction;

/** The roles to offer, or the private refusal naming why not. */
type PanelRoles =
  | { readonly ok: true; readonly roles: readonly Role[] }
  | {
      readonly ok: false;
      readonly key: string;
      readonly params?: Record<string, string | number>;
    };

/** The invoker's guild profile when they may post a panel at all. */
export const panelAuthor = (interaction: PanelInteraction): GuildMember | undefined => {
  const member = interaction.member;
  return interaction.guild !== null &&
    member !== null &&
    'permissions' in member &&
    typeof member.permissions !== 'string' &&
    member.permissions.has('ManageRoles')
    ? (member as GuildMember)
    : undefined;
};

/** Resolve `roleIds` in order, refusing on the first that cannot be offered. */
export const checkPanelRoles = (
  interaction: PanelInteraction,
  member: GuildMember,
  roleIds: readonly string[],
): PanelRoles => {
  const guild = interaction.guild;
  if (guild === null) return { ok: false, key: 'errors:command.guild_not_found' };
  if (roleIds.length === 0) return { ok: false, key: 'replies:role_message.no_valid_id' };
  if (roleIds.length > MAX_PANEL_ROLES)
    return { ok: false, key: 'replies:role_message.too_many', params: { max: MAX_PANEL_ROLES } };
  const roles: Role[] = [];
  for (const id of roleIds) {
    const role = guild.roles.cache.get(id);
    if (role === undefined)
      return { ok: false, key: 'replies:role_message.role_not_found', params: { id } };
    if (!isSelfAssignableRole(role, guild.members.me) || !canOfferRole(role, member))
      return { ok: false, key: 'replies:role_message.role_not_assignable', params: { id } };
    roles.push(role);
  }
  return { ok: true, roles };
};

export const refusePanel = async (
  interaction: PanelInteraction,
  bot: BaseBot,
  key: string,
  params?: Record<string, string | number>,
): Promise<void> => {
  await interaction.reply({
    content: bot.t(key, params),
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
};

/** Post the panel publicly: the reply holds the first message, follow-ups the rest. */
export const postRolePanel = async (
  interaction: PanelInteraction,
  bot: BaseBot,
  roles: readonly Role[],
): Promise<void> => {
  const [first = [], ...rest] = buildRolePanels(roles, {
    prompt: bot.t('replies:role_message.prompt'),
    toggle: bot.t('replies:role_message.toggle'),
  });
  await interaction.reply(v2Message(first));
  for (const panel of rest) await interaction.followUp(v2Message(panel));
};
