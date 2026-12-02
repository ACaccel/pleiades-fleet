/**
 * The **Details** button beside a `/db list` row: shows that row's full
 * document in a new ephemeral reply, leaving the list panel in place.
 */
import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { ButtonHandler } from '@button';

import { DbInspectError } from '../../../core/errors';
import { bindTranslator } from '../../../core/i18n';
import { dbInspectServiceFor } from '../../commands/db-shared/access';
import { decodeDbViewCustomId } from '../../commands/db-shared/custom-id';
import { dbFailure } from '../../commands/db-shared/failure';
import { buildDocumentReply } from '../../commands/db-shared/document-view';
import { guildLabel } from '../../commands/db-shared/values';

export default class db_view extends ButtonHandler {
  public override async execute(interaction: ButtonInteraction, bot: BaseBot): Promise<void> {
    const t = bindTranslator(bot.translator);
    try {
      const service = dbInspectServiceFor(bot, interaction.user.id);
      const target = decodeDbViewCustomId(interaction.customId);
      if (service === undefined || target === undefined) {
        throw new DbInspectError('DB_INSPECT_SESSION_EXPIRED');
      }
      service.assertSession(target.token, interaction.user.id);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const view = await service.documentAt(target.token, target.row, interaction.user.id);
      await interaction.editReply(
        buildDocumentReply(view, guildLabel(interaction.client, view.database, t), t),
      );
    } catch (error) {
      await dbFailure(interaction, bot, error);
    }
  }
}
