import {
  MessageFlags,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';

import type { BaseBot } from '@bot';
import { bindTranslator, type BoundTranslate } from '../../../core/i18n';
import { deleteGiveaway } from '../../../application/giveaway/giveaway';
import { replyForError } from '../../../infra/discord/reply-for-error';
import {
  noticeContainer,
  v2Edit,
  type NoticeTone,
  type V2TopLevelComponent,
} from '../../../infra/discord/v2';
import type { GiveawayDoc } from '../../../persistence/schemas/giveaway.schema';
import { databaseUnavailableMessage } from './common';
import { buildGiveawayDepsFromBot } from './deps-from-bot';
import { buildGiveawayDeleteList, cancelAuthority } from './delete-rows';

type Requester = ChatInputCommandInteraction | StringSelectMenuInteraction;

/** The giveaways `interaction`'s user may cancel; none without a database. */
const cancellable = async (
  interaction: Requester,
  bot: BaseBot,
  guildId: string,
): Promise<readonly GiveawayDoc[]> => {
  const repos = buildGiveawayDepsFromBot(bot).registry.getRepos(guildId);
  if (!repos) return [];
  const listResult = await repos.giveaway.listAll();
  if (!listResult.ok) throw listResult.error;
  const mayCancel = cancelAuthority(interaction, bot);
  return listResult.value.filter((g) => mayCancel(g.prize_owner_id));
};

export const handleGiveawayDeletePrompt = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
): Promise<void> => {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const t = bindTranslator(bot.translator);
  const deps = buildGiveawayDepsFromBot(bot);
  try {
    const guild = interaction.guild;
    if (!guild) {
      await interaction.editReply({ content: t('errors:command.guild_not_found') });
      return;
    }

    if (!deps.registry.getRepos(guild.id)) {
      await interaction.editReply({ content: databaseUnavailableMessage(bot, guild.id, t) });
      return;
    }

    const giveaways = await cancellable(interaction, bot, guild.id);
    if (giveaways.length === 0) {
      await interaction.editReply({ content: t('replies:giveaway.no_active_giveaways') });
      return;
    }

    await interaction.editReply(v2Edit([buildGiveawayDeleteList(giveaways, guild.id, t, bot)]));
  } catch (error) {
    await replyForError(interaction, bot, error, 'replies:giveaway.failed', interaction.guild?.id);
  }
};

/** The listing after a selection: the outcome on top, then what is still cancellable. */
const listingWithNotice = async (
  interaction: StringSelectMenuInteraction,
  bot: BaseBot,
  t: BoundTranslate,
  tone: NoticeTone,
  text: string,
): Promise<V2TopLevelComponent[]> => {
  const notice = noticeContainer(tone, text);
  const guildId = interaction.guild?.id;
  if (guildId === undefined) return [notice];
  const giveaways = await cancellable(interaction, bot, guildId);
  return giveaways.length === 0
    ? [notice]
    : [notice, buildGiveawayDeleteList(giveaways, guildId, t, bot)];
};

/**
 * A selection from the cancel listing. The listing is re-rendered in
 * place with the outcome on top, so a cancelled giveaway leaves it.
 */
export const handleGiveawayDeleteSelection = async (
  interaction: StringSelectMenuInteraction,
  bot: BaseBot,
): Promise<void> => {
  await interaction.deferUpdate();
  const t = bindTranslator(bot.translator);
  const deps = buildGiveawayDepsFromBot(bot);
  const show = async (tone: NoticeTone, text: string): Promise<void> => {
    await interaction.editReply(v2Edit(await listingWithNotice(interaction, bot, t, tone, text)));
  };
  try {
    const message_id = interaction.values[0];
    if (!message_id) {
      await show('error', t('replies:giveaway.missing_message_id'));
      return;
    }

    const guild = interaction.guild;
    if (!guild) {
      await show('error', t('errors:command.guild_not_found'));
      return;
    }

    const outcome = await deleteGiveaway(
      deps,
      guild.id,
      message_id,
      cancelAuthority(interaction, bot),
    );
    switch (outcome.status) {
      case 'deleted':
        await show('success', t('replies:giveaway.delete_success'));
        return;
      case 'giveaway_not_found':
        await show('warning', t('replies:giveaway.delete_not_found'));
        return;
      case 'forbidden':
        await show('error', t('replies:giveaway.delete_forbidden'));
        return;
      case 'guild_not_found':
        await show('error', t('errors:command.guild_not_found'));
        return;
      case 'no_db':
        await show('error', databaseUnavailableMessage(bot, guild.id, t));
        return;
      default: {
        // Compile-time exhaustiveness guard: a new
        // DeleteGiveawayOutcome variant must be mapped above.
        const _exhaustive: never = outcome;
        return _exhaustive;
      }
    }
  } catch (error) {
    await replyForError(interaction, bot, error, 'replies:giveaway.failed', interaction.guild?.id);
  }
};
