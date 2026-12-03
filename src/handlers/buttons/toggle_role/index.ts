import type { ButtonInteraction, Guild, GuildMember } from 'discord.js';
import { MessageFlags } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '@button';

import { requestClaimCardRefresh } from '../../../application/temp-role/claim-card';
import { logError } from '../../../core/logger';
import { decodeId } from '../../../infra/discord/custom-id';
import { isSelfAssignableRole } from '../../../infra/discord/self-assignable-role';
import { scheduledDepsFromBot } from '../../scheduled-deps';

/**
 * The claim / remove button of `/role panel` panels and temporary-role
 * claim cards. A temporary role's card then redraws its holder count.
 */
export default class toggle_role extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const member = interaction.member as GuildMember;
    const guild = interaction.guild as Guild;
    const [roleId = ''] = decodeId(interaction.customId, 'toggle_role', 1) ?? [];
    const role = guild.roles.cache.get(roleId);
    if (!role) {
      await interaction.reply({
        content: bot.t('replies:toggle_role.role_not_found'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    // Recheck on every click: the role's permissions or position may have
    // changed since the panel was posted.
    if (!isSelfAssignableRole(role, guild.members.me)) {
      await interaction.reply({
        content: bot.t('replies:toggle_role.role_not_assignable'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const removing = member.roles.cache.has(roleId);
    if (removing) await member.roles.remove(roleId);
    else await member.roles.add(roleId);
    await interaction.reply({
      content: bot.t(`replies:toggle_role.${removing ? 'removed' : 'added'}`, { role: role.name }),
      flags: MessageFlags.Ephemeral,
    });
    await refreshTempRoleCard(bot, guild.id, roleId);
  }
}

/** Redraw the claim card when `roleId` is a temporary role; a lookup failure only logs. */
const refreshTempRoleCard = async (
  bot: BaseBot,
  guildId: string,
  roleId: string,
): Promise<void> => {
  const found = await bot.getRepos(guildId)?.tempRole.findByRoleId(roleId);
  if (found === undefined) return;
  if (!found.ok) {
    logError(bot.logger, guildId, found.error);
    return;
  }
  if (found.value !== undefined)
    requestClaimCardRefresh(scheduledDepsFromBot(bot), guildId, roleId);
};
