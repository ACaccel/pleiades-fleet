import type { Guild } from 'discord.js';

import { logGuildEvent, logSystem, type Logger } from '../../../core/logger';
import type { GuildOnboardingPort } from '../../../core/plugin';

/**
 * Onboard a freshly joined guild through the {@link GuildOnboardingPort}.
 *
 * The port owns the two infrastructure actions a new guild needs —
 * connecting its per-guild database and registering the bot's slash
 * commands. The plugin merely resolves the port and invokes it, so no
 * plugin code reaches into `BaseBot` internals.
 *
 * A failed onboarding is caught and logged rather than rethrown: the
 * dispatcher already isolates subscription failures, but onboarding is
 * a structural side effect (not user-facing) and the structured
 * operator log is the actionable record. Letting it escape would only
 * produce a less-contextual dispatcher-level error line.
 */
export const handleGuildCreate = async (
  onboardingPort: GuildOnboardingPort,
  logger: Logger | undefined,
  guild: Guild,
): Promise<void> => {
  try {
    await onboardingPort.onboardGuild(guild.id);
    // Promoted from `logSystem` to `logGuildEvent` so the file sink
    // files it under `logs/<bot>/<guildId>/` rather than the bot-root
    // directory — the line is per-guild by definition.
    logGuildEvent(
      logger,
      guild.id,
      'guild_create',
      {
        guildId: guild.id,
        ownerId: guild.ownerId,
        memberCount: guild.memberCount,
      },
      guild.name,
    );
  } catch (err: unknown) {
    logSystem(
      logger,
      `guild-events: failed to onboard guild ${guild.name} (${guild.id}): ${String(err)}`,
    );
  }
};
