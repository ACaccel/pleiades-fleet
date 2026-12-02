import {
  GuildMember,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { canPublishAnnouncements } from '../../application/announcement/access';
import type { AnnouncementDeps } from '../../application/announcement/deps';
import { bindTranslator, type BoundTranslate } from '../../core/i18n';
import { logError, logSystem, ops } from '../../core/logger';
import { isExpiredInteractionError } from '../../infra/discord/expired-interaction';
import { AnnounceNotice, type AnnounceActor } from './session';

export type AnnounceComponentInteraction =
  | ButtonInteraction
  | ModalSubmitInteraction
  | StringSelectMenuInteraction;
export type AnnounceInteraction = AnnounceComponentInteraction | ChatInputCommandInteraction;

export interface AnnounceContext {
  readonly guild: Guild;
  readonly member: GuildMember;
  readonly actor: AnnounceActor;
  readonly deps: AnnouncementDeps;
  readonly t: BoundTranslate;
  /** The server's configured zone, read inside the guild context. */
  readonly timeZone: string;
}

const depsFromBot = (bot: BaseBot): AnnouncementDeps => ({
  client: bot.client,
  botId: bot.clientId,
  registry: bot.guildRegistry,
  jobMap: bot.jobMap,
  logger: bot.requireLogger(),
  translator: bot.translator,
  settings: bot.guildSettings,
  isAdmin: (userId) => bot.isAdmin(userId),
});

/**
 * The invoking member, fetched fresh, after checking that announcements
 * exist on this bot, the guild's database is connected and the member may
 * publish. Every command and component calls this before acting.
 */
export const announceContext = async (
  interaction: AnnounceInteraction,
  bot: BaseBot,
  options: { readonly fresh: boolean } = { fresh: true },
): Promise<AnnounceContext> => {
  const guild = interaction.guild;
  if (!guild || !interaction.guildId) throw new AnnounceNotice('errors:command.guild_only');
  if (!bot.guildSettings || !bot.getRepos(guild.id)?.announcement)
    throw new AnnounceNotice('replies:announce.unavailable');
  const member =
    !options.fresh && interaction.member instanceof GuildMember
      ? interaction.member
      : await guild.members.fetch({ user: interaction.user.id, force: true });
  const settings = bot.guildSettings.get(guild.id)?.settings;
  if (!canPublishAnnouncements(member, settings, (id) => bot.isAdmin(id)))
    throw new AnnounceNotice('replies:announce.forbidden');
  return {
    guild,
    member,
    actor: { applicationId: interaction.applicationId, guildId: guild.id, userId: member.id },
    deps: depsFromBot(bot),
    t: bindTranslator(bot.translator),
    timeZone: bot.timeZone,
  };
};

const traceId = (): string => Math.random().toString(36).slice(2, 8).padStart(6, '0');

/**
 * Answer a refusal or failure privately. Component errors arrive as a
 * follow-up so the preview or panel they came from stays intact.
 */
export const reportAnnounceError = async (
  interaction: AnnounceInteraction,
  bot: BaseBot,
  error: unknown,
): Promise<void> => {
  const t = bindTranslator(bot.translator);
  let content: string;
  if (error instanceof AnnounceNotice) content = t(error.key, error.params);
  else {
    const id = traceId();
    logError(bot.logger, interaction.guildId, error);
    logSystem(bot.logger, ops.router.handlerError(id));
    content = t('replies:announce.failed', { traceId: id });
  }
  const payload = { content, allowedMentions: { parse: [] } } as const;
  try {
    if (interaction.isChatInputCommand() && interaction.deferred && !interaction.replied)
      await interaction.editReply(payload);
    else if (interaction.deferred || interaction.replied)
      await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  } catch (sendError: unknown) {
    if (!isExpiredInteractionError(sendError)) throw sendError;
    logSystem(bot.logger, ops.router.replySkipped(sendError.code));
  }
};
