import type { ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import type { CommandAction, CommandOptions } from '../../command';

import { getOptionalString } from '../../../../infra/discord/options';
import { scoreFor } from '../shared/score';

export default class FunScoreAction implements CommandAction {
  public readonly options: CommandOptions = {
    string: [{ name: 'subject', required: false, maxLength: 100 }],
    user: [{ name: 'user', required: false }],
  };

  public async execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void> {
    const t = bot.t;
    // A member beats free text; with neither, the invoker scores themselves.
    const user = interaction.options.getUser('user') ?? undefined;
    const member = user ? interaction.options.getMember('user') : interaction.member;
    const subjectText = getOptionalString(interaction, 'subject');
    const target = user ?? (subjectText === undefined ? interaction.user : undefined);
    const name =
      target !== undefined
        ? member && 'displayName' in member
          ? member.displayName
          : target.displayName
        : (subjectText ?? '');
    const { score, commentKey } = scoreFor(target?.id ?? subjectText ?? '', bot.timeZone);

    await interaction.reply({
      content: `${t('replies:give_score.result', { persona: bot.personaName, subject: name, score })}\n> ${t(commentKey)}`,
      allowedMentions: { parse: [] },
    });
  }
}
