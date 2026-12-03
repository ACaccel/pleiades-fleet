/**
 * `BaseBot` -> dependencies of the scheduled-item services (activities,
 * giveaways, roll calls, temp roles) for the interaction path. Plugins
 * build the same bundle from their context; keeping the bridge here keeps
 * the `BaseBot` dependency out of the shared services.
 */
import type { BaseBot } from '@bot';

import type { ScheduledCardDeps } from '../application/scheduled-card-deps';
import { systemClock, type Clock } from '../core/time';
import type { Repos } from '../persistence/repositories';

export const scheduledDepsFromBot = (
  bot: BaseBot,
): ScheduledCardDeps<keyof Repos> & { readonly clock: Clock } => ({
  client: bot.client,
  registry: bot.guildRegistry,
  jobMap: bot.jobMap,
  logger: bot.requireLogger(),
  translator: bot.translator,
  cardRefresher: bot.cardRefresher,
  // The interaction path runs on the wall clock; plugins use the injected
  // `ctx.clock`, the same clock in production and a fake one under test.
  clock: systemClock,
});
