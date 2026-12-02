import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command } from '@cmd';

import { requireGuildRepos } from '../../require-guild-repos';

import { replyForError } from '../../../infra/discord/reply-for-error';
import { getRequiredString } from '../../../infra/discord/options';
import { parseReplyLimits } from '../../../core/config/reply-limits';
import { isReplyCapExempt } from '../reply-shared/authority';

export default class add_reply extends Command {
  constructor() {
    super();
    this.setConfig({
      name: 'add_reply',
      category: 'community',
      options: {
        string: [
          { name: 'keyword', required: true, maxLength: 100 },
          { name: 'reply', required: true, maxLength: 2000 },
        ],
      },
    });
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    await interaction.deferReply();
    // The confirmation is public, so a refusal retracts the deferred reply
    // and tells only the requester.
    const refuse = async (key: 'member_limit' | 'guild_limit', max: number): Promise<void> => {
      await interaction.deleteReply();
      await interaction.followUp({
        content: bot.translator?.t(`replies:add_reply.${key}`, { max }) ?? '',
        flags: MessageFlags.Ephemeral,
      });
    };
    try {
      const input = getRequiredString(interaction, 'keyword');
      const reply = getRequiredString(interaction, 'reply');

      const repos = await requireGuildRepos(bot, interaction);
      if (repos === null) return;
      // Repo methods return Result<T, DatabaseError>. An `err` is
      // re-thrown so the surrounding catch runs the standard log +
      // failure-reply path.
      const existPairResult = await repos.reply.findExactPair(input, reply);
      if (!existPairResult.ok) throw existPairResult.error;
      const existPair = existPairResult.value;

      if (existPair.length === 0) {
        const limits = parseReplyLimits(bot.config);
        const guildCountResult = await repos.reply.countAll();
        if (!guildCountResult.ok) throw guildCountResult.error;
        if (guildCountResult.value >= limits.maxRepliesPerGuild) {
          await refuse('guild_limit', limits.maxRepliesPerGuild);
          return;
        }
        if (!isReplyCapExempt(interaction, bot)) {
          const memberCountResult = await repos.reply.countByCreator(interaction.user.id);
          if (!memberCountResult.ok) throw memberCountResult.error;
          if (memberCountResult.value >= limits.maxRepliesPerMember) {
            await refuse('member_limit', limits.maxRepliesPerMember);
            return;
          }
        }
        const createResult = await repos.reply.create(input, reply, interaction.user.id);
        if (!createResult.ok) throw createResult.error;
        await interaction.editReply({
          content: bot.translator?.t('replies:add_reply.added', { input, reply }) ?? '',
          allowedMentions: { parse: [] },
        });
      } else {
        await interaction.editReply({
          content: bot.translator?.t('replies:add_reply.already_exists', { input, reply }) ?? '',
          allowedMentions: { parse: [] },
        });
      }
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
