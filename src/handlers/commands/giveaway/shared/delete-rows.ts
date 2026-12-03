import {
  ActionRowBuilder,
  ContainerBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  time,
  TimestampStyles,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';

import type { BaseBot } from '@bot';
import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { V2_MAX_TEXT_LENGTH, joinWithinLimit, textBlock } from '../../../../infra/discord/v2';
import type { GiveawayDoc } from '../../../../persistence/schemas/giveaway.schema';
import { encodeId } from '../../../../infra/discord/custom-id';

// Discord allows at most 25 options per string-select, so the delete
// prompt pages giveaways across multiple selects instead of silently
// dropping any past the first 25.
const MAX_OPTIONS_PER_SELECT = 25;
/** Five selects keep the listing far inside the 40-component limit. */
const MAX_SELECTS = 5;
// Discord caps a select-option label at 100 chars; keep the prize short
// enough that the formatted "<prize> — ends at <time>" label still fits.
const MAX_PRIZE_LABEL_LENGTH = 50;

/**
 * Whether the requester may cancel a giveaway owned by `ownerId`: its
 * creator, a member who moderates messages or events, or a bot admin.
 */
export const cancelAuthority =
  (interaction: ChatInputCommandInteraction | StringSelectMenuInteraction, bot: BaseBot) =>
  (ownerId: string): boolean =>
    ownerId === interaction.user.id ||
    bot.isAdmin(interaction.user.id) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages) === true ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageEvents) === true;

/**
 * Build the paged string-select rows offering each active giveaway as
 * a delete target. Each row carries a distinct `customId` page suffix
 * because Discord requires unique component ids within a message; the
 * select handler only reads the selected value (the message id).
 */
const buildGiveawayDeleteRows = (
  giveaways: readonly GiveawayDoc[],
  t: BoundTranslate,
  bot: BaseBot,
): ActionRowBuilder<StringSelectMenuBuilder>[] => {
  // Select labels cannot render Discord timestamps, so format in the bot's zone.
  const formatEnd = new Intl.DateTimeFormat(bot.language ?? bot.config.language ?? 'zh-TW', {
    timeZone: bot.timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const rows: ActionRowBuilder<StringSelectMenuBuilder>[] = [];
  const offered = Math.min(giveaways.length, MAX_OPTIONS_PER_SELECT * MAX_SELECTS);
  for (let i = 0; i < offered; i += MAX_OPTIONS_PER_SELECT) {
    const page = i / MAX_OPTIONS_PER_SELECT;
    const select = new StringSelectMenuBuilder()
      .setCustomId(encodeId('giveaway_delete', page))
      .setPlaceholder(t('replies:giveaway.delete_select_placeholder'))
      .addOptions(
        giveaways.slice(i, Math.min(i + MAX_OPTIONS_PER_SELECT, offered)).map((g) => {
          const prize =
            g.prize.length > MAX_PRIZE_LABEL_LENGTH
              ? `${g.prize.slice(0, MAX_PRIZE_LABEL_LENGTH)}…`
              : g.prize;
          const endTime = formatEnd.format(new Date(g.end_time));
          return new StringSelectMenuOptionBuilder()
            .setLabel(t('replies:giveaway.delete_option_label', { prize, endTime }).slice(0, 100))
            .setValue(g.message_id);
        }),
      );
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }
  return rows;
};

/**
 * The cancel listing as one V2 container: a line per giveaway with its end
 * time and a link to its card, ending in an "N more" line when the text
 * budget runs out, and the selects that cancel one.
 */
export const buildGiveawayDeleteList = (
  giveaways: readonly GiveawayDoc[],
  guildId: string,
  t: BoundTranslate,
  bot: BaseBot,
): ContainerBuilder => {
  const heading = `### ${t('replies:giveaway.delete_list_title', { count: giveaways.length })}`;
  const lines = giveaways.map((g) =>
    t('replies:giveaway.delete_list_line', {
      prize: g.prize,
      endTime: time(Math.floor(g.end_time / 1000), TimestampStyles.RelativeTime),
      link: `https://discord.com/channels/${guildId}/${g.channel_id}/${g.message_id}`,
    }),
  );
  const body = joinWithinLimit(lines, {
    maxLength: V2_MAX_TEXT_LENGTH - heading.length - 1,
    more: (count) => t('replies:giveaway.delete_list_more', { count }),
  });
  return new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(heading, body))
    .addActionRowComponents(...buildGiveawayDeleteRows(giveaways, t, bot));
};
