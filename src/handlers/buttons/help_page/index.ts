/**
 * Navigation buttons of the `/help` views: a command's "Details", its "Back"
 * and the category pager. Each press re-renders the message it sits on; the
 * view is ephemeral, so whoever presses is the member who asked.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '@button';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { v2Edit } from '../../../infra/discord/v2';
import { buildCategoryPage } from '../../commands/help/help-category-page';
import { buildCommandPage } from '../../commands/help/help-command-page';
import { decodeHelpTarget } from '../../commands/help/help-id';
import { helpViewerOf } from '../../commands/help/help-viewer';
import { helpOverviewPayload } from '../../commands/help/overview-payload';

export default class help_page extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    try {
      const target = decodeHelpTarget(interaction.customId);
      const viewer = helpViewerOf(bot, interaction);
      if (target === undefined) {
        await interaction.reply({
          content: bot.t('replies:help.stale'),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (target.kind === 'overview') {
        await interaction.update(helpOverviewPayload(bot, interaction.client.user, viewer));
        return;
      }
      if (target.kind === 'category') {
        await interaction.update(
          v2Edit(
            buildCategoryPage(
              bot.commandHandlers,
              bot.translator,
              target.category,
              viewer,
              target.page,
            ),
          ),
        );
        return;
      }
      const command = [...bot.commandHandlers.values()].find(
        (candidate) => candidate.config.name === target.name,
      );
      if (command === undefined) {
        await interaction.reply({
          content: bot.t('replies:help.unknown_command', { name: target.name }),
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.update(
        v2Edit(buildCommandPage(command, bot.translator, viewer, target.back)),
      );
    } catch (error) {
      await replyForError(interaction, bot, error, 'replies:help.failed', interaction.guildId);
    }
  }
}
