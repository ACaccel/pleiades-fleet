import { MessageFlags } from 'discord.js';
import type { Interaction, Message, PartialMessage } from 'discord.js';
import { z } from 'zod';
import { findThreadMessageSource } from './thread-message-source';

import type { Translator } from '../core/i18n';
import type { Logger } from '../core/logger';
import type { ThreadModerationRepo } from '../persistence/repositories/thread-moderation.repo';
import { isUnknownMessageError } from '../infra/discord/unknown-resource';

export const threadModerationConfigSchema = z.object({ enabled: z.boolean() }).strict();

export const parseThreadModerationConfig = (raw: unknown): boolean =>
  raw === undefined ? false : threadModerationConfigSchema.parse(raw).enabled;

interface ThreadChannelContext {
  readonly id: string;
  readonly ownerId?: string | null;
  isThread(): boolean;
}

interface Dependencies {
  readonly botId: string;
  readonly logger: Logger;
  readonly translator: Translator;
  readonly getRepo: (
    guildId: string,
  ) =>
    | Pick<ThreadModerationRepo, 'isBlocked' | 'recordMessageSource' | 'findMessageSource'>
    | undefined;
  readonly isAdmin: (userId: string) => boolean;
  /** Clock for timed bans; defaults to `Date.now`. */
  readonly now?: () => number;
}

/**
 * Gate before event fan-out so no reply races with message deletion.
 *
 * `ClientEventBridge` awaits it before dispatching a message to plugins and
 * before routing an interaction; a moderation plugin in the parallel event
 * dispatcher would race with replies and is insufficient. A rejected message
 * therefore also skips this bot's guild-event attachment cache and update
 * mirrors. Only this bot process is gated: other bot processes keep their own
 * event handling and restrictions, and handlers already running when a ban is
 * written are not cancelled. The repository caches "not blocked" answers per
 * process for a minute and drops a thread's answers on every ban or manager
 * change it writes, so this process sees a ban on the next event and another
 * process sharing the bot ID within a minute. An edit of an uncached message
 * whose author Discord sent along is judged without fetching the message.
 */
export class ThreadModeration {
  public constructor(private readonly deps: Dependencies) {}

  private async blocked(
    guildId: string | null,
    channel: ThreadChannelContext | null,
    userId: string,
  ): Promise<boolean> {
    if (!guildId || !channel?.isThread()) return false;
    if (channel.ownerId === userId || this.deps.isAdmin(userId)) return false;
    const repo = this.deps.getRepo(guildId);
    if (!repo) throw new Error('Thread moderation repository is unavailable');
    const result = await repo.isBlocked(
      this.deps.botId,
      channel.id,
      userId,
      (this.deps.now ?? Date.now)(),
    );
    if (!result.ok) throw result.error;
    return result.value;
  }

  public async allowMessage(
    message: Message | PartialMessage,
    deleteNewMessage: boolean,
  ): Promise<boolean> {
    // A fetch returns the same message, so this guild ID also holds for `resolved`.
    const { guildId } = message;
    if (!guildId || !message.channel.isThread()) return true;
    let botAuthored = message.author?.bot === true;
    try {
      // A human author is all the check needs; bot replies need the full message.
      const needsFetch = message.partial && (message.author === null || message.author.bot);
      const resolved: Message | PartialMessage = needsFetch ? await message.fetch() : message;
      if (resolved.author === null) throw new Error('Thread message author is unavailable');
      botAuthored = resolved.author.bot;
      const userId = botAuthored
        ? await findThreadMessageSource(
            // Already fetched above when partial; this only narrows the type.
            resolved.partial ? await resolved.fetch() : resolved,
            this.deps.botId,
            this.deps.getRepo(guildId),
          )
        : resolved.author.id;
      if (userId === undefined) {
        this.deps.logger.debug(
          { guildId: resolved.guildId, messageId: resolved.id },
          'thread moderation preserved a bot response without an attributable source',
        );
        return true;
      }
      if (!(await this.blocked(resolved.guildId, resolved.channel, userId))) {
        return true;
      }
      if (deleteNewMessage || botAuthored) {
        // Persist before deletion so delayed replies can resolve a removed original.
        try {
          const repo = this.deps.getRepo(guildId);
          if (!repo) throw new Error('Thread moderation repository is unavailable');
          const recorded = await repo.recordMessageSource(
            this.deps.botId,
            resolved.channel.id,
            resolved.id,
            userId,
          );
          if (!recorded.ok) throw recorded.error;
        } catch (err) {
          this.deps.logger.error(
            { err, guildId: resolved.guildId, messageId: resolved.id },
            'thread moderation could not preserve a blocked message source',
          );
        }
        try {
          await resolved.delete();
        } catch (err) {
          // Another moderation client may already have removed this message.
          if (!isUnknownMessageError(err)) {
            this.deps.logger.error(
              { err, guildId: resolved.guildId, messageId: resolved.id },
              'thread moderation could not delete a blocked message',
            );
          }
        }
      }
      return false;
    } catch (err) {
      this.deps.logger.error({ err, guildId: message.guildId }, 'thread moderation lookup failed');
      // Unverified bot origins must never delete unrelated responses; human access stays closed.
      return botAuthored;
    }
  }

  public async allowInteraction(interaction: Interaction): Promise<boolean> {
    let key = 'replies:thread_moderation.blocked';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Leave time for Discord's initial acknowledgement without deferring a
      // command that may need to open a modal or choose its own reply mode.
      const denied = await Promise.race([
        this.interactionBlocked(interaction),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Thread moderation lookup timed out')), 1500);
        }),
      ]);
      if (!denied) {
        return true;
      }
    } catch (err) {
      this.deps.logger.error(
        { err, guildId: interaction.guildId },
        'thread moderation lookup failed',
      );
      key = 'replies:thread_moderation.unavailable';
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (interaction.isAutocomplete()) {
      await interaction.respond([]);
    } else if (interaction.isRepliable()) {
      await interaction.reply({
        content: this.deps.translator.t(key),
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
    return false;
  }

  private async interactionBlocked(interaction: Interaction): Promise<boolean> {
    if (!interaction.guildId || this.deps.isAdmin(interaction.user.id)) return false;
    if (!interaction.channelId) throw new Error('Thread moderation channel ID is unavailable');
    const channel =
      interaction.channel ?? (await interaction.client.channels.fetch(interaction.channelId));
    if (!channel) throw new Error('Thread moderation channel is unavailable');
    return this.blocked(interaction.guildId, channel, interaction.user.id);
  }
}
