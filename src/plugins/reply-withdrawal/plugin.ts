/**
 * ReplyWithdrawalPlugin — deletes a bot's replies when the member message
 * they answer is deleted.
 *
 * Features hand their replies to the {@link ReplyRecorder} this factory
 * returns; the plugin owns the {@link ReplyWithdrawal} behind it and feeds it
 * deletions. Deletions are read from the raw gateway stream because
 * discord.js emits `messageDelete` only for messages in its cache, which is
 * empty after a restart, and enabling message partials would also change
 * which edits and reactions every other plugin receives.
 */
import { Routes } from 'discord.js';

import {
  ReplyWithdrawal,
  type AnsweredMessage,
  type ReplyRecorder,
} from '../../application/reply-withdrawal/reply-withdrawal';
import { logError } from '../../core/logger';
import type { Plugin } from '../../core/plugin';
import { TOKENS } from '../../bot/tokens';
import '../../infra/discord/raw-gateway-event';

const PLUGIN_ID = 'reply-withdrawal';

export interface ReplyWithdrawalPluginOptions {
  readonly botId: string;
}

interface ReplyWithdrawalPlugin {
  readonly plugin: Plugin;
  /** Records nothing until the plugin has initialised. */
  readonly recorder: ReplyRecorder;
}

interface MessageDeletion {
  readonly guildId: string;
  readonly channelId: string;
  readonly messageIds: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The guild message deletion a gateway packet announces, if it is one. */
export const decodeMessageDeletion = (packet: unknown): MessageDeletion | undefined => {
  if (!isRecord(packet) || !isRecord(packet['d'])) return undefined;
  const { guild_id: guildId, channel_id: channelId, id, ids } = packet['d'];
  if (typeof guildId !== 'string' || typeof channelId !== 'string') return undefined;
  if (packet['t'] === 'MESSAGE_DELETE' && typeof id === 'string') {
    return { guildId, channelId, messageIds: [id] };
  }
  if (packet['t'] === 'MESSAGE_DELETE_BULK' && Array.isArray(ids)) {
    const messageIds = ids.filter((value): value is string => typeof value === 'string');
    return messageIds.length === 0 ? undefined : { guildId, channelId, messageIds };
  }
  return undefined;
};

export const createReplyWithdrawalPlugin = (
  options: ReplyWithdrawalPluginOptions,
): ReplyWithdrawalPlugin => {
  let withdrawal: ReplyWithdrawal | undefined;

  return {
    recorder: {
      recordReply: (original: AnsweredMessage, reply: { readonly id: string }): void => {
        withdrawal?.recordReply(original, reply);
      },
    },
    plugin: {
      id: PLUGIN_ID,

      async init(ctx): Promise<void> {
        const client = ctx.resolve(TOKENS.DiscordClient);
        const registry = ctx.resolve(TOKENS.GuildRegistry);
        withdrawal = new ReplyWithdrawal({
          botId: options.botId,
          clock: ctx.clock,
          logger: ctx.logger,
          getRepo: (guildId) => registry.getRepos(guildId)?.replyLink,
          deleteMessage: async (channelId, messageId) => {
            await client.rest.delete(Routes.channelMessage(channelId, messageId));
          },
        });
      },

      events: {
        raw: async (ctx, packet): Promise<void> => {
          if (withdrawal === undefined) return;
          const deletion = decodeMessageDeletion(packet);
          if (deletion === undefined) return;
          try {
            await withdrawal.withdraw(deletion.guildId, deletion.channelId, deletion.messageIds);
          } catch (err: unknown) {
            logError(ctx.logger, deletion.guildId, err);
          }
        },
      },
    },
  };
};
