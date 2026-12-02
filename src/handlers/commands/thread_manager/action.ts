import { MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { unwrap } from '@core/result';
import { Command } from '../command';
import {
  assertThreadApplicant,
  requireThreadRepo,
  resolveManagedThread,
  targetThreadId,
  ThreadManagementError,
  threadManagementFailure,
} from '../../thread-management-common';
import {
  buildManagerListReply,
  loadManagerAssignments,
  managerListPageCount,
} from '../../thread-manager-list-view';
import { bindTranslator } from '../../../core/i18n';

export default class thread_manager extends Command {
  constructor() {
    super();
    const thread = [{ name: 'thread', required: false }];
    const user = [{ name: 'user', required: true }];
    this.setConfig({
      name: 'thread_manager',
      category: 'community',
      guildOnly: true,
      subcommands: [
        { name: 'add', options: { channel: thread, user } },
        { name: 'remove', options: { channel: thread, user } },
        {
          name: 'list',
          options: { channel: thread, integer: [{ name: 'page', required: false, min: 1 }] },
        },
      ],
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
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
        const pages = managerListPageCount(list.assignments.length);
        const page = interaction.options.getInteger('page') ?? 1;
        if (!Number.isSafeInteger(page) || page < 1 || page > pages) {
          await interaction.editReply({
            content:
              bot.translator?.t('replies:thread_moderation.list_invalid_page', { pages }) ?? '',
            allowedMentions: { parse: [] },
          });
          return;
        }
        // `page` only picks the first page; the panel's buttons page in place.
        await interaction.editReply(
          buildManagerListReply(bindTranslator(bot.translator), list, page),
        );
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
        content:
          bot.translator?.t(
            `replies:thread_moderation.manager_${action === 'add' ? 'added' : 'removed'}`,
            { user: `<@${user.id}>` },
          ) ?? '',
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      await threadManagementFailure(interaction, bot, error);
    }
  }
}
