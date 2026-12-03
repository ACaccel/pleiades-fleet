import { MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import type { CommandAction, CommandOptions } from '../../command';
import {
  assertThreadApplicant,
  requireThreadRepo,
  resolveManagedThread,
  targetThreadId,
  ThreadManagementError,
  threadManagementFailure,
} from '../../../thread-shared/management-common';
import {
  buildManagerListReply,
  loadManagerAssignments,
} from '../../../thread-shared/manager-list-view';

type ManagerRoute = 'add' | 'remove' | 'list';

const THREAD = [{ name: 'thread', required: false }];
const USER = [{ name: 'user', required: true }];
const MANAGER_OPTIONS: Readonly<Record<ManagerRoute, CommandOptions>> = {
  add: { channel: THREAD, user: USER },
  remove: { channel: THREAD, user: USER },
  list: { channel: THREAD },
};

/** `/thread manager add|remove|list`: bot admins assign thread managers. */
export default class ThreadManagerAction implements CommandAction {
  public readonly options: CommandOptions;

  constructor(route: ManagerRoute) {
    this.options = MANAGER_OPTIONS[route];
  }

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (!bot.isAdmin(interaction.user.id)) throw new ThreadManagementError('manager_admin_only');
      if (!interaction.guild) throw new ThreadManagementError('thread_only');
      const repo = requireThreadRepo(bot, interaction.guild.id);
      const action = interaction.options.getSubcommand();
      if (action === 'list') {
        const list = await loadManagerAssignments(
          bot,
          repo,
          interaction.guild,
          interaction.options.getChannel('thread')?.id,
        );
        // The panel opens on its first page; its buttons page in place.
        await interaction.editReply(buildManagerListReply(bot.t, list, 1));
        return;
      }
      if (action !== 'add' && action !== 'remove') throw new ThreadManagementError('claim_stale');
      const thread = await resolveManagedThread(interaction.guild, targetThreadId(interaction));
      const user = interaction.options.getUser('user', true);
      if (action === 'add') {
        if (
          thread.ownerId === user.id ||
          bot.isAdmin(user.id) ||
          unwrap(await repo.isManager(bot.clientId, thread.id, user.id))
        ) {
          throw new ThreadManagementError('manager_already');
        }
        await assertThreadApplicant(thread, user.id);
      }
      unwrap(
        await repo.setManager(
          bot.clientId,
          thread.id,
          user.id,
          interaction.user.id,
          action === 'add',
          Date.now(),
        ),
      );
      await interaction.editReply({
        content: bot.t(
          `replies:thread_moderation.manager_${action === 'add' ? 'added' : 'removed'}`,
          { user: `<@${user.id}>` },
        ),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      await threadManagementFailure(interaction, bot, error);
    }
  }
}
