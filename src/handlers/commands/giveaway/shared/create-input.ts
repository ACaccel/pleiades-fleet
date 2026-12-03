import type { Guild, ModalSubmitInteraction, SendableChannels } from 'discord.js';

import type { BaseBot } from '@bot';
import type { BoundTranslate } from '../../../../core/i18n';
import type { GiveawayDeps } from '../../../../application/giveaway/giveaway';
import type { Repos } from '../../../../persistence/repositories';
import { ancestorChannelIdsOf } from '../../../../infra/discord';
import { decodeId } from '../../../../infra/discord/custom-id';
import { databaseUnavailableMessage } from './common';
import { GIVEAWAY_MODAL } from './build-giveaway-modal';
import { MAX_GIVEAWAY_WINNERS, parseWinnerCount } from './winner-count';

/** A step's value, or the private reply that refuses the submission. */
type Step<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reply: string };

export interface GiveawayForm {
  readonly duration: string;
  readonly winners: number;
  readonly prize: string;
  readonly description: string;
}

export interface Destination {
  readonly guild: Guild;
  readonly channel: SendableChannels;
  readonly repos: Pick<Repos, 'giveaway'>;
}

/** The modal's fields, trimmed; modals have no numeric input, so winners are parsed here. */
export const readForm = (
  interaction: ModalSubmitInteraction,
  t: BoundTranslate,
): Step<GiveawayForm> => {
  const field = (id: string): string => interaction.fields.getTextInputValue(id).trim();
  const [duration, winnerRaw, prize] = [field('duration'), field('winner_num'), field('prize')];
  if (!duration || !winnerRaw || !prize)
    return { ok: false, reply: t('replies:giveaway.missing_required_fields') };
  const winners = parseWinnerCount(winnerRaw);
  if (winners === undefined)
    return {
      ok: false,
      reply: t('replies:giveaway.invalid_winner_num', { max: MAX_GIVEAWAY_WINNERS }),
    };
  return { ok: true, value: { duration, winners, prize, description: field('description') } };
};

/** Where the card goes: the current or the configured channel, if giveaways run there. */
export const resolveDestination = (
  interaction: ModalSubmitInteraction,
  bot: BaseBot,
  deps: GiveawayDeps,
  t: BoundTranslate,
): Step<Destination> => {
  const guild = interaction.guild;
  if (!guild) return { ok: false, reply: t('errors:command.guild_not_found') };
  // The destination chosen on the command rides in the modal's custom ID.
  const configured = decodeId(interaction.customId, GIVEAWAY_MODAL, 1)?.[0] === 'configured';
  const channel = configured ? deps.registry.getChannel(guild.id, 'giveaway') : interaction.channel;
  if (!channel?.isSendable()) return { ok: false, reply: t('errors:command.channel_not_found') };
  const scope = ancestorChannelIdsOf(channel, guild.channels.cache);
  if (bot.guildSettings && !bot.guildSettings.isEnabled(guild.id, 'giveaways', channel.id, scope))
    return {
      ok: false,
      reply: t('replies:settings.feature_disabled', {
        feature: t('replies:settings.feature.giveaways'),
      }),
    };
  const repos = deps.registry.getRepos(guild.id);
  if (!repos) return { ok: false, reply: databaseUnavailableMessage(bot, guild.id, t) };
  return { ok: true, value: { guild, channel, repos } };
};
