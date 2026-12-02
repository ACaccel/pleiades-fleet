import type { Client } from 'discord.js';
import type { Job } from 'node-schedule';

import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Translator } from '../../core/i18n';
import type { Logger } from '../../core/logger';
import type { GuildLookup } from '../guild-lookup';

/**
 * What the announcement service needs from its host. The `/announce`
 * handlers build it from `BaseBot`; the recovery plugin builds the same
 * bundle from its context.
 */
export interface AnnouncementDeps {
  readonly client: Client;
  /** The application ID posts are recorded under. */
  readonly botId: string;
  readonly registry: GuildLookup<'announcement'>;
  readonly jobMap: Map<string, Job>;
  readonly logger: Logger;
  readonly translator: Translator | undefined;
  readonly settings: GuildSettingsRuntime | undefined;
  /** Configured bot admins, who may always publish. */
  readonly isAdmin: (userId: string) => boolean;
  readonly now?: () => number;
}

export const nowOf = (deps: Pick<AnnouncementDeps, 'now'>): number => (deps.now ?? Date.now)();
