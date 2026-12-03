import type { Client } from 'discord.js';
import type { Job } from 'node-schedule';

import type { CardRefresher } from '@core/scheduling';
import type { Translator } from '../core/i18n';
import type { Logger } from '../core/logger';
import type { Repos } from '../persistence/repositories';
import type { GuildLookup } from './guild-lookup';

/**
 * What a service with stored, scheduled items and live cards (activities,
 * giveaways, roll calls) needs, narrowed to the repositories `K` it reads.
 * Handlers build it from `BaseBot` and plugins from their context, so the
 * service never depends on either.
 */
export interface ScheduledCardDeps<K extends keyof Repos> {
  readonly client: Client;
  readonly registry: GuildLookup<K>;
  readonly jobMap: Map<string, Job>;
  readonly logger: Logger;
  readonly translator: Translator;
  readonly cardRefresher: CardRefresher;
}
