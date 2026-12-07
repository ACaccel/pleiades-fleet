/**
 * Plugin lifecycle context for the guild-events plugin, whose `init`
 * resolves the logger, registry, rank policy and onboarding port from the
 * container. The container is real so a missing binding fails the way it
 * would in the host.
 */
import { TOKENS } from '../../src/bot/tokens';
import type { GuildRegistry } from '../../src/bot/guild-registry';
import { createContainer } from '../../src/core/ioc';
import {
  createPermissionRankPolicy,
  type GuildOnboardingPort,
  type PermissionRankPolicy,
} from '../../src/core/plugin';
import { systemClock, type Clock } from '../../src/core/time';
import { buildGuildRegistry } from './guild-registry';
import { buildPluginContext, silentLogger } from './runtime';

interface GuildEventsContextInput {
  readonly registry?: GuildRegistry;
  readonly policy?: PermissionRankPolicy;
  readonly clock?: Clock;
  readonly onboarding?: GuildOnboardingPort;
}

/** Client id the plugin's deps carry; names its attachment cache tree. */
export const GUILD_EVENTS_BOT_ID = '1400000000000000001';

const connectedOnboarding: GuildOnboardingPort = {
  onboardGuild: async () => ({
    guildId: 'g1',
    databaseConnected: true,
    commandsRegistered: true,
  }),
};

export const buildGuildEventsContext = (
  input: GuildEventsContextInput = {},
): ReturnType<typeof buildPluginContext> => {
  const logger = silentLogger();
  const container = createContainer();
  container.registerSingleton(TOKENS.Logger, () => logger);
  container.registerSingleton(TOKENS.GuildRegistry, () => input.registry ?? buildGuildRegistry());
  container.registerSingleton(
    TOKENS.PermissionRankPolicy,
    () => input.policy ?? createPermissionRankPolicy({}),
  );
  container.registerSingleton(
    TOKENS.GuildOnboardingPort,
    () => input.onboarding ?? connectedOnboarding,
  );
  return buildPluginContext({
    logger,
    clock: input.clock ?? systemClock,
    resolve: container.resolve.bind(container),
  });
};
