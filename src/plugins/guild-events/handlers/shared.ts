/**
 * What the guild-events handlers share: the dependencies `init` resolves, the
 * event-channel lookup and its failure-tolerant send, the disclosure gate and
 * partial-message hydration.
 */
import type { Message, PartialMessage, TextChannel } from 'discord.js';

import type { GuildRegistry } from '../../../bot/guild-registry';
import type { GuildSettingsRuntime } from '../../../core/guild-settings';
import { logError, type Logger } from '../../../core/logger';
import type {
  GuildOnboardingPort,
  PermissionRankPolicy,
  PluginEventContext,
} from '../../../core/plugin';
import { ancestorChannelIdsOf, type AttachmentCache } from '../../../infra/discord';
import type { EventActor, EventPayload } from '../views';

const EVENT_CHANNEL = 'event';

/** Everything the event handlers read, resolved once in `init`. */
export interface GuildEventsDeps {
  readonly settings?: GuildSettingsRuntime;
  readonly registry: GuildRegistry;
  readonly policy: PermissionRankPolicy;
  readonly onboardingPort: GuildOnboardingPort;
  /** The bot-root logger, not the plugin child: audit lines are per-guild. */
  readonly logger: Logger;
  /** Pre-delete attachment cache; `undefined` when the operator disabled it. */
  readonly cache: AttachmentCache | undefined;
}

/** The event context a card needs: the guild's language and the clock. */
export type CardContext = Pick<PluginEventContext, 'translator' | 'clock'>;

export const resolveEventChannel = (
  registry: GuildRegistry,
  guildId: string,
): TextChannel | undefined => {
  const channel = registry.getChannel(guildId, EVENT_CHANNEL);
  if (channel === undefined) return undefined;
  // Use `isSendable()` — discord.js's narrowing predicate models
  // exactly the "this channel accepts .send" capability the mirror needs.
  return channel.isSendable() ? (channel as TextChannel) : undefined;
};

/**
 * Mirror a card to the event channel, swallowing send failures so a
 * misconfigured channel (perms revoked, channel deleted between cache
 * read and send) never suppresses the audit-log side effects that
 * follow. Without the swallow, a Discord-side rejection here would
 * abort the surrounding handler before the audit-log writes ran.
 *
 * The bot tag on the structured error line is ambient via the
 * logger's base bindings (`createBootstrapLogger` attaches `{ bot }`),
 * so no `clientId` parameter is threaded through.
 */
export const safeSend = async (
  channel: TextChannel,
  payload: EventPayload,
  logger: Logger | undefined,
  guildId: string,
  context: string,
): Promise<void> => {
  try {
    await channel.send(payload);
  } catch (err: unknown) {
    logError(logger, guildId, err, {
      component: 'guild-events',
      message: `${context} card mirror failed`,
    });
  }
};

/** The card header's person: display name and avatar of a user or message author. */
export const actorOf = (user: {
  readonly id: string;
  readonly displayName: string;
  displayAvatarURL(): string;
}): EventActor => ({ id: user.id, name: user.displayName, avatarUrl: user.displayAvatarURL() });

/**
 * Whether the `event`-channel card for a message is withheld: the guild switched
 * the feature off for its channel, or the channel is above the `guild_events`
 * rank ceiling. Rank gates DISCLOSURE only; the local record runs regardless.
 */
export const mirrorSuppressed = (
  { settings, policy }: Pick<GuildEventsDeps, 'settings' | 'policy'>,
  guildId: string,
  message: Message | PartialMessage,
): boolean =>
  (settings !== undefined &&
    !settings.isEnabled(
      guildId,
      'guild_events',
      message.channel.id,
      ancestorChannelIdsOf(message.channel, message.guild?.channels.cache),
    )) ||
  policy.isSuppressed(
    guildId,
    'guild_events',
    message.channel.id,
    ancestorChannelIdsOf(message.channel, message.guild?.channels.cache),
  );

/**
 * Hydrate a partial message, tolerating a fetch rejection. A deleted
 * message's `fetch()` rejects with `Unknown Message`; swallowing it (after an
 * error line) lets the unconditional local-record path still run on whatever
 * the cache held, rather than aborting the whole handler. On `messageUpdate`
 * the content guards already ran before this call, so there the tolerance
 * covers attachment hydration rather than content. The narrowing of `guildId`
 * to a string is the caller's responsibility (the guards run first).
 */
export const fetchPartialMessage = async (
  message: Message | PartialMessage,
  logger: Logger | undefined,
  guildId: string,
): Promise<void> => {
  if (!message.partial) return;
  try {
    await message.fetch();
  } catch (err: unknown) {
    logError(logger, guildId, err, {
      component: 'guild-events',
      message: 'partial message fetch failed',
    });
  }
};
