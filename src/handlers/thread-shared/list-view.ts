import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  time,
  TimestampStyles,
  type InteractionEditReplyOptions,
} from 'discord.js';
import type { BaseBot } from '@bot';
import { encodeId } from '../../infra/discord/custom-id';
import { pageWindow } from '../../infra/discord/v2';
import type { ThreadBlock } from '../../persistence/repositories/thread-moderation.repo';

const PAGE_SIZE = 20;

export const buildThreadListReply = (
  bot: BaseBot,
  threadId: string,
  actorId: string,
  blocks: readonly ThreadBlock[],
  requestedPage: number,
): InteractionEditReplyOptions => {
  const t = bot.t;
  const users = [...blocks].sort((a, b) =>
    a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0,
  );
  const line = ({ userId, until }: ThreadBlock): string =>
    until === undefined
      ? `<@${userId}> (\`${userId}\`)`
      : t('replies:thread_moderation.list_entry_until', {
          user: `<@${userId}> (\`${userId}\`)`,
          until: `${time(new Date(until), TimestampStyles.LongDateShortTime)} (${time(new Date(until), TimestampStyles.RelativeTime)})`,
        });
  // Pages are one-based in the text and custom IDs; the window clamps them.
  const window = pageWindow(users, requestedPage - 1, PAGE_SIZE);
  const page = window.page + 1;
  const pages = window.pageCount;
  const button = (label: string, target: number, disabled: boolean): ButtonBuilder =>
    new ButtonBuilder()
      .setCustomId(encodeId('thread_list', actorId, threadId, target))
      .setLabel(label)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled);
  return {
    content:
      users.length === 0
        ? t('replies:thread_moderation.list_empty')
        : [
            t('replies:thread_moderation.list_header', { count: users.length, page, pages }),
            ...window.items.map(line),
          ].join('\n'),
    allowedMentions: { parse: [] },
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        button(t('replies:thread_moderation.list_previous'), page - 1, page === 1),
        button(t('replies:thread_moderation.list_refresh'), page, false),
        button(t('replies:thread_moderation.list_next'), page + 1, page === pages),
      ),
    ],
  };
};
