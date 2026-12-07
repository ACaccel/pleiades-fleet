/**
 * Default interaction middlewares for {@link InteractionRouter}.
 *
 *   - {@link createDispatchMiddleware} — terminal stage. Routes the
 *     interaction to the right `execute*` dispatcher based on its
 *     discriminant, including the autocomplete branch, which is
 *     answered with suggestions rather than a reply. Calls `next()`
 *     after dispatch so logging middleware runs.
 *   - {@link createChannelLoggingMiddleware} — interaction audit line and
 *     usage count for every dispatched interaction, plus the command card in the debug
 *     channel. Consults the {@link PermissionRankPolicy} so commands run in
 *     channels above the `channel_logging` rank ceiling stay out of the
 *     debug feed (the durable audit line is never suppressed).
 *     A middleware so a bot that wants a different logging policy
 *     declares one instead of overriding the command dispatcher.
 */
import { EMBED_COLORS } from '../infra/discord/presentation-colors';
import { featureForInteraction } from '../application/guild-settings/feature-gate';
import {
  EntertainmentGate,
  entertainmentCommandFor,
} from '../application/guild-settings/entertainment';
import { ContainerBuilder, MessageFlags, channelMention, time, userMention } from 'discord.js';
import { textBlock, v2Message } from '../infra/discord/v2';
import type { BaseBot } from './index';
import { executeAutocomplete, executeCommand } from '@cmd';
import { executeButton } from '@button';
import { executeModal } from '@modal';
import { executeSSM } from '@select-menu';
import { logGuildEvent } from '@core/logger';
import { withGuildContext } from '@core/i18n';
import {
  ancestorChannelIdsOf,
  commandPath,
  describeInteraction,
  sendChannelLog,
} from '../infra/discord';
import { guildIdForInteraction } from '../core/plugin/event-guild';
import type {
  InteractionContext,
  InteractionMiddleware,
  PermissionRankPolicy,
} from '../core/plugin';

/**
 * `InteractionContext.state` flag set when dispatch refused an interaction
 * (feature switched off, entertainment cooldown), so it is not counted as
 * a use of the feature.
 */
const USAGE_REFUSED = 'usage.refused';

/** Keep shared translator/time-zone readers scoped across the entire dispatch chain. */
export const createGuildLocaleMiddleware = (bot: BaseBot): InteractionMiddleware => ({
  name: 'guild-locale',
  run: (ctx, next) =>
    withGuildContext(bot.translator, guildIdForInteraction(ctx.interaction), next),
});

/**
 * Routes the inbound interaction to the matching dispatcher. Calls
 * `next()` after dispatch so observability middleware (channel logger,
 * future tracing hooks) still runs even when the dispatcher returned a
 * user-facing reply.
 */
export const createDispatchMiddleware = (bot: BaseBot): InteractionMiddleware => {
  // One gate per middleware keeps cooldowns isolated per application.
  const entertainment = new EntertainmentGate();
  return {
    name: 'dispatch',
    async run(ctx: InteractionContext, next): Promise<void> {
      const interaction = ctx.interaction;
      const settings = bot.guildSettings;
      if (settings && interaction.guildId) {
        const commandId =
          interaction.isChatInputCommand() ||
          interaction.isContextMenuCommand() ||
          interaction.isAutocomplete()
            ? bot.commandHandlers.get(interaction.commandName)?.config.name
            : undefined;
        const feature = featureForInteraction(interaction, commandId);
        if (
          feature &&
          !settings.isEnabled(
            interaction.guildId,
            feature,
            interaction.channelId ?? undefined,
            ancestorChannelIdsOf(interaction.channel, interaction.guild?.channels.cache),
          )
        ) {
          if (interaction.isAutocomplete()) await interaction.respond([]);
          else if (interaction.isRepliable()) {
            await interaction.reply({
              content: bot.t(
                settings.get(interaction.guildId)
                  ? 'replies:settings.feature_disabled'
                  : 'replies:settings.unavailable',
                { feature: bot.t(`replies:settings.feature.${feature}`) },
              ),
              flags: MessageFlags.Ephemeral,
            });
          }
          ctx.state.set(USAGE_REFUSED, true);
          await next();
          return;
        }
        const command = entertainmentCommandFor(interaction, commandId);
        if (command) {
          const access = entertainment.check(
            settings,
            interaction.guildId,
            interaction.user.id,
            command,
          );
          if (!access.allowed) {
            if (interaction.isRepliable())
              await interaction.reply({
                content: bot.t(
                  access.reason === 'cooldown'
                    ? 'replies:settings.entertainment_cooldown'
                    : 'replies:settings.entertainment_disabled',
                  access.reason === 'cooldown' ? { seconds: access.seconds } : undefined,
                ),
                flags: MessageFlags.Ephemeral,
              });
            ctx.state.set(USAGE_REFUSED, true);
            await next();
            return;
          }
        }
      }
      // Autocomplete first: it is the one branch that must never reply,
      // and answering it is a different verb (`respond`) with a
      // three-second budget. `executeAutocomplete` swallows its own
      // failures, so the chain below still runs either way.
      if (interaction.isAutocomplete()) {
        await executeAutocomplete(interaction, bot);
      } else if (interaction.isChatInputCommand() || interaction.isContextMenuCommand()) {
        await executeCommand(interaction, bot);
      } else if (interaction.isModalSubmit()) {
        await executeModal(interaction, bot);
      } else if (interaction.isButton()) {
        await executeButton(interaction, bot);
      } else if (
        interaction.isStringSelectMenu() ||
        interaction.isChannelSelectMenu() ||
        interaction.isRoleSelectMenu()
      ) {
        await executeSSM(interaction, bot);
      } else if (interaction.isRepliable()) {
        await interaction.reply({
          content: bot.t('errors:command.unsupported_interaction_type'),
          flags: MessageFlags.Ephemeral,
        });
      }
      await next();
    },
  };
};

interface ChannelLoggingMiddlewareConfig {
  /**
   * Privacy / clearance ranking. A command whose channel (or its parent
   * thread) is suppressed for the `channel_logging` feature stays out of
   * the debug feed.
   */
  readonly policy: PermissionRankPolicy;
}

/**
 * One command in the debug channel: a compact container with the command path,
 * the user, the channel and a Discord timestamp. Mentions render as names but
 * never ping. Labels follow the bot's language, the timestamp renders in each
 * reader's local time, and argument values are deliberately omitted.
 */
const commandLogMessage = (
  t: (key: string) => string,
  entry: {
    readonly command: string;
    readonly userId: string;
    readonly channelId: string;
    readonly at: number;
  },
): ReturnType<typeof v2Message> =>
  v2Message([
    new ContainerBuilder()
      .setAccentColor(EMBED_COLORS.info)
      .addTextDisplayComponents(
        textBlock(
          `**${entry.command}**`,
          `${t('replies:base_bot.command_log.user')} ${userMention(entry.userId)} · ${t(
            'replies:base_bot.command_log.channel',
          )} ${channelMention(entry.channelId)}`,
          `-# ${t('replies:base_bot.command_log.executed_at')} ${time(
            Math.floor(entry.at / 1000),
            'f',
          )}`,
        ),
      ),
  ]);

/** Headline (and `eventType`) of the interaction audit line. */
const INTERACTION_EVENT = 'interaction_create';

/**
 * Emits the interaction audit line and the debug-channel command card.
 *
 * The audit line covers every interaction the router dispatches (commands,
 * context menus, buttons, selects, modals; not autocomplete) and records
 * `kind`, `feature` ({@link describeInteraction}), `userId` and `channelId`:
 * ids rather than display or channel names, so the line stays stable and
 * carries no member-chosen text. It is written for guild and DM
 * interactions alike and is never suppressed.
 *
 * Guild interactions also count as a use of their feature for the
 * {@link BaseBot.usageRecorder}, except those dispatch refused.
 *
 * The debug-channel card stays limited to slash and context-menu commands
 * in guilds. The {@link PermissionRankPolicy} (matching the channel or its
 * parent thread against the `channel_logging` ceiling) and the guild's
 * `channel_logging` switch suppress the card only.
 */
export const createChannelLoggingMiddleware = (
  bot: BaseBot,
  config: ChannelLoggingMiddlewareConfig,
): InteractionMiddleware => ({
  name: 'channel-logging',
  async run(ctx: InteractionContext, next): Promise<void> {
    // try/finally so the durable audit line STILL lands even if dispatch
    // threw. Re-throw any caught error so the outer handler still
    // surfaces it to the user.
    try {
      await next();
    } finally {
      const interaction = ctx.interaction;
      const described = describeInteraction(interaction);
      if (described !== undefined) {
        const details = {
          kind: described.kind,
          feature: described.feature,
          userId: interaction.user.id,
          channelId: interaction.channelId,
        };
        if (interaction.guild) {
          logGuildEvent(
            bot.logger,
            interaction.guild.id,
            INTERACTION_EVENT,
            details,
            interaction.guild.name,
          );
        } else {
          const headline = INTERACTION_EVENT.toUpperCase();
          bot.logger?.info({ eventType: headline, ...details }, headline);
        }
        if (interaction.guildId !== null && ctx.state.get(USAGE_REFUSED) !== true) {
          bot.usageRecorder.record(interaction.guildId, described.feature, interaction.user.id);
        }
      }
      if (
        (interaction.isChatInputCommand() || interaction.isContextMenuCommand()) &&
        interaction.guildId !== null
      ) {
        const suppressed =
          (bot.guildSettings !== undefined &&
            !bot.guildSettings.isEnabled(
              interaction.guildId,
              'channel_logging',
              interaction.channelId,
              ancestorChannelIdsOf(interaction.channel, interaction.guild?.channels.cache),
            )) ||
          config.policy.isSuppressed(
            interaction.guildId,
            'channel_logging',
            interaction.channelId,
            ancestorChannelIdsOf(interaction.channel, interaction.guild?.channels.cache),
          );
        if (!suppressed) {
          void sendChannelLog(
            bot.logger,
            bot.getGuildInfo(interaction.guildId)?.channels?.debug,
            commandLogMessage(bot.t, {
              command: interaction.isChatInputCommand()
                ? commandPath(interaction)
                : interaction.commandName,
              userId: interaction.user.id,
              channelId: interaction.channelId,
              at: interaction.createdTimestamp,
            }),
          );
        }
      }
    }
  },
});
