import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { requireGuildRepos } from '../../../require-guild-repos';

import { replyForError } from '../../../../infra/discord/reply-for-error';
import { getOptionalString, getRequiredString } from '../../../../infra/discord/options';
import { parseReplyLimits } from '../../../../core/config/reply-limits';
import type { NewReply } from '../../../../persistence/repositories/reply.repo';
import { REPLY_TYPES } from '../../../../persistence/schemas/reply.schema';
import { isReplyCapExempt } from '../shared/authority';

/** The entry the options describe, or the key of the reason they do not describe one. */
const entryOf = (interaction: ChatInputCommandInteraction): NewReply | string => {
  const reply = getRequiredString(interaction, 'reply');
  const keyword = getOptionalString(interaction, 'keyword');
  if (getOptionalString(interaction, 'type') === 'random') {
    return keyword === undefined ? { type: 'random', reply } : 'keyword_not_allowed';
  }
  return keyword === undefined || keyword.trim() === ''
    ? 'keyword_required'
    : { type: 'keyword', input: keyword, reply };
};

/**
 * `/reply add`: every refusal is private; only the confirmation of a new
 * entry is public, and it pings nobody.
 */
export default class ReplyAddAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [
      { name: 'reply', required: true, maxLength: 2000 },
      { name: 'keyword', required: false, maxLength: 100 },
      { name: 'type', required: false, choices: REPLY_TYPES.map((value) => ({ value })) },
    ],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const t = (key: string, params?: Record<string, string | number>): string =>
      bot.t(`replies:add_reply.${key}`, params);
    const refuse = async (content: string): Promise<void> => {
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
    };
    try {
      const entry = entryOf(interaction);
      if (typeof entry === 'string') {
        await refuse(t(entry));
        return;
      }
      const params: Record<string, string> =
        entry.type === 'random'
          ? { reply: entry.reply }
          : { input: entry.input, reply: entry.reply };
      const suffix = entry.type === 'random' ? '_random' : '';

      const repos = await requireGuildRepos(bot, interaction);
      if (repos === null) return;
      // A repo `err` is re-thrown into the standard log + failure-reply path.
      const existing = await repos.reply.findExact(entry);
      if (!existing.ok) throw existing.error;
      if (existing.value.length > 0) {
        await refuse(t(`already_exists${suffix}`, params));
        return;
      }
      const limits = parseReplyLimits(bot.config);
      const guildCount = await repos.reply.countAll();
      if (!guildCount.ok) throw guildCount.error;
      if (guildCount.value >= limits.maxRepliesPerGuild) {
        await refuse(t('guild_limit', { max: limits.maxRepliesPerGuild }));
        return;
      }
      if (!isReplyCapExempt(interaction, bot)) {
        const memberCount = await repos.reply.countByCreator(interaction.user.id);
        if (!memberCount.ok) throw memberCount.error;
        if (memberCount.value >= limits.maxRepliesPerMember) {
          await refuse(t('member_limit', { max: limits.maxRepliesPerMember }));
          return;
        }
      }
      const created = await repos.reply.create(entry, interaction.user.id);
      if (!created.ok) throw created.error;
      // The deferral is private, so the public confirmation replaces it.
      await interaction.deleteReply();
      await interaction.followUp({
        content: t(`added${suffix}`, params),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      await replyForError(
        interaction,
        bot,
        error,
        'replies:add_reply.failed',
        interaction.guild?.id,
      );
    }
  }
}
