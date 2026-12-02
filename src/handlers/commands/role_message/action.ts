import type { ChatInputCommandInteraction, GuildMember, Role } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '../command';
import { requireCapture } from '../../../core/regex-capture';
import { v2Edit, v2Message } from '../../../infra/discord/v2';
import { MAX_PANEL_ROLES, buildRolePanels } from './panel-view';

import { canOfferRole, isSelfAssignableRole } from '../../../infra/discord/self-assignable-role';
import { replyForError } from '../../../infra/discord/reply-for-error';
import { getRequiredString } from '../../../infra/discord/options';
export default class role_message extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'role_message',
      category: 'community',
      guildOnly: true,
      options: {
        string: [
          {
            name: 'roles',
            required: true,
          },
        ],
      },
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply();
    try {
      const guild = interaction.guild;
      if (!guild) {
        await interaction.editReply({
          content: bot.translator?.t('errors:command.guild_not_found') ?? '',
        });
        return;
      }
      const member = interaction.member as GuildMember;
      if (!member.permissions.has('ManageRoles')) {
        await interaction.editReply({
          content: bot.translator?.t('replies:role_message.no_permission') ?? '',
        });
        return;
      }

      // Verify IDs format and existence
      const roles = getRequiredString(interaction, 'roles');
      if (!roles || !roles.match(/^<@&\d+>(\s*<@&\d+>)*$/)) {
        await interaction.editReply({
          content: bot.translator?.t('replies:role_message.format_error') ?? '',
        });
        return;
      }
      // A role named twice would put two buttons with one custom ID in a message.
      const roleIds = [
        ...new Set(
          Array.from(roles.matchAll(/<@&(\d+)>/g)).map((match) => requireCapture(match, 1)),
        ),
      ];
      if (roleIds.length > MAX_PANEL_ROLES) {
        await interaction.editReply({
          content:
            bot.translator?.t('replies:role_message.too_many', { max: MAX_PANEL_ROLES }) ?? '',
        });
        return;
      }
      const validRoles: Role[] = [];
      for (const roleId of roleIds) {
        const role = guild.roles.cache.get(roleId);
        if (!role) {
          await interaction.editReply({
            content: bot.translator?.t('replies:role_message.role_not_found', { id: roleId }) ?? '',
          });
          return;
        }
        if (!isSelfAssignableRole(role, guild.members.me) || !canOfferRole(role, member)) {
          await interaction.editReply({
            content:
              bot.translator?.t('replies:role_message.role_not_assignable', { id: roleId }) ?? '',
            allowedMentions: { parse: [] },
          });
          return;
        }
        validRoles.push(role);
      }
      if (validRoles.length === 0) {
        await interaction.editReply({
          content: bot.translator?.t('replies:role_message.no_valid_id') ?? '',
        });
        return;
      }

      const [first = [], ...rest] = buildRolePanels(validRoles, {
        prompt: bot.translator?.t('replies:role_message.prompt') ?? '',
        toggle: bot.translator?.t('replies:role_message.toggle') ?? '',
      });
      await interaction.editReply(v2Edit(first));
      for (const panel of rest) await interaction.followUp(v2Message(panel));
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:role_message.failed',
        interaction.guild?.id,
      );
    }
  }
}
