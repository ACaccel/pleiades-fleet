import { MessageFlags } from 'discord.js';
import type { Interaction, Message, PartialMessage } from 'discord.js';

import type { MemberPunishments } from '../application/moderation-vote/member-punishments';
import { timeWithRelative } from '../application/moderation-vote/vote-card';
import type { Translator } from '../core/i18n';
import type { Logger } from '../core/logger';
import { suppressAutoReplies } from '../infra/discord/suppressed-auto-replies';

interface Dependencies {
  readonly punishments: MemberPunishments;
  readonly logger: Logger;
  readonly translator: Translator | undefined;
  /** Configured bot admins, who are never restricted. */
  readonly isAdmin: (userId: string) => boolean;
}

const isUnknownMessage = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === 10008;

/**
 * Enforces `/ban_user` punishments before event fan-out, in every channel of
 * the punished member's guild: a message ban deletes new messages and keeps
 * them from plugins and auto-replies, and any punishment refuses the
 * member's interactions with this bot. Bots and bot admins are exempt.
 * Lookups are in memory, so the gate costs a map read per event.
 *
 * The event bridge runs this gate before thread moderation in the same
 * pre-fan-out sequence, and the first gate that refuses an event stops it,
 * so the two compose and a bot without thread moderation still enforces
 * punishments. Only bots that expose `/ban_user` get the gate, since
 * nothing else adds punishments. Expired entries are ignored and pruned by
 * `MemberPunishments`.
 */
export class PunishmentGate {
  public constructor(private readonly deps: Dependencies) {}

  public async allowMessage(
    message: Message | PartialMessage,
    deleteNewMessage: boolean,
  ): Promise<boolean> {
    const guildId = message.guildId;
    if (!guildId || this.deps.punishments.isEmpty()) return true;
    let resolved: Message;
    try {
      resolved = message.partial ? await message.fetch() : message;
    } catch (err) {
      // A message that cannot be read cannot be attributed; leave it to plugins.
      this.deps.logger.debug({ err, guildId }, 'punishment gate could not resolve a message');
      return true;
    }
    const author = resolved.author;
    if (author.bot || this.deps.isAdmin(author.id)) return true;
    if (!this.deps.punishments.messagesBlocked(guildId, author.id)) return true;
    // Marked synchronously so auto-replies stay silent even if deletion is slow or fails.
    suppressAutoReplies(resolved);
    if (deleteNewMessage) {
      try {
        await resolved.delete();
      } catch (err) {
        if (!isUnknownMessage(err)) {
          this.deps.logger.error(
            { err, guildId, messageId: resolved.id },
            'punishment gate could not delete a blocked message',
          );
        }
      }
    }
    return false;
  }

  public async allowInteraction(interaction: Interaction): Promise<boolean> {
    const guildId = interaction.guildId;
    const user = interaction.user;
    if (!guildId || user.bot || this.deps.isAdmin(user.id)) return true;
    const until = this.deps.punishments.restrictedUntil(guildId, user.id);
    if (until === undefined) return true;
    if (interaction.isAutocomplete()) {
      await interaction.respond([]);
    } else if (interaction.isRepliable()) {
      await interaction.reply({
        content:
          this.deps.translator?.t('replies:ban_user.restricted', {
            until: timeWithRelative(until),
          }) ?? '',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
    return false;
  }
}
