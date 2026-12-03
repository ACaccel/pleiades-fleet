import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';

import type { BaseBot } from '@bot';
import { logError } from '../../../../core/logger';
import { JobManager, parseDuration } from '@core/scheduling';
import {
  findGiveaway,
  giveawayAnnouncement,
  giveawayJobKey,
  runGiveawayDraw,
  type GiveawayDeps,
} from '../../../../application/giveaway/giveaway';
import { scheduledDepsFromBot } from '../../../scheduled-deps';
import { readForm, resolveDestination, type Destination, type GiveawayForm } from './create-input';

const MIN_DURATION_MS = 60_000;
const MAX_DURATION_MS = 30 * 24 * 60 * 60_000;

/**
 * Posts the card, stores the giveaway and schedules its draw. False when
 * the card could not be posted; a failed store withdraws the card and
 * throws, since a giveaway without a record would never be drawn.
 */
const publishGiveaway = async (
  deps: GiveawayDeps,
  { guild, channel, repos }: Destination,
  form: GiveawayForm,
  ownerId: string,
  endTime: number,
): Promise<boolean> => {
  const end = new Date(endTime);
  const { prize, winners, description } = form;
  const messageId = await giveawayAnnouncement(
    channel,
    prize,
    ownerId,
    winners,
    end,
    description,
    deps,
  );
  if (!messageId) return false;
  // `channel_id` lets the reboot path re-resolve the channel for the result.
  const created = await repos.giveaway.create({
    winner_num: winners,
    prize,
    description,
    end_time: endTime,
    channel_id: channel.id,
    prize_owner_id: ownerId,
    participants: [],
    message_id: messageId,
  });
  if (!created.ok) {
    await channel.messages.delete(messageId).catch(() => undefined);
    throw created.error;
  }
  if (await findGiveaway(deps, guild.id, messageId)) {
    new JobManager(deps.jobMap, deps.logger).schedule(giveawayJobKey(messageId), end, () =>
      runGiveawayDraw(deps, guild.id, messageId),
    );
  }
  return true;
};

export const handleGiveawayCreate = async (
  interaction: ModalSubmitInteraction,
  bot: BaseBot,
): Promise<void> => {
  // Validation errors are private; on success the acknowledgement is
  // deleted, leaving the giveaway card as the only visible output.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const t = bot.t;
  const deps = scheduledDepsFromBot(bot);
  try {
    const form = readForm(interaction, t);
    if (!form.ok) return void (await interaction.editReply({ content: form.reply }));
    const destination = resolveDestination(interaction, bot, deps, t);
    if (!destination.ok) return void (await interaction.editReply({ content: destination.reply }));
    const durationMs = parseDuration(form.value.duration);
    if (durationMs === null || durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
      await interaction.editReply({ content: t('replies:giveaway.invalid_duration') });
      return;
    }
    const endTime = Date.now() + durationMs;
    const published = await publishGiveaway(
      deps,
      destination.value,
      form.value,
      interaction.user.id,
      endTime,
    );
    if (!published) {
      await interaction.editReply({ content: t('replies:giveaway.create_announce_failed') });
      return;
    }
    await interaction.deleteReply();
  } catch (error) {
    logError(bot.logger, interaction.guild?.id ?? null, error);
    await interaction.editReply({ content: t('replies:giveaway.create_failed') });
  }
};
