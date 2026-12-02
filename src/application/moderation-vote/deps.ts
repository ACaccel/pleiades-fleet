import type { Client } from 'discord.js';
import type { Job } from 'node-schedule';

import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Translator } from '../../core/i18n';
import type { Logger } from '../../core/logger';
import type { CardRefresher } from '../../core/scheduling';
import type { GuildLookup } from '../guild-lookup';
import type { MemberPunishments } from './member-punishments';

/**
 * What the moderation vote service needs from its host. The slash-command
 * handlers build it from `BaseBot`; the recovery plugin builds the same
 * bundle from its context and composition-root callbacks.
 */
export interface ModerationVoteDeps {
  readonly client: Client;
  /** The application ID votes are recorded under. */
  readonly botId: string;
  readonly registry: GuildLookup<'moderationVote' | 'threadModeration'>;
  readonly jobMap: Map<string, Job>;
  readonly cardRefresher: CardRefresher;
  /** `/ban_user` punishments in force, which the event gate enforces. */
  readonly punishments: MemberPunishments;
  readonly logger: Logger;
  readonly translator: Translator | undefined;
  readonly settings: GuildSettingsRuntime | undefined;
  /** How results name this bot; read when they are posted, inside the guild's locale. */
  readonly personaName: () => string;
  /** Configured bot admins, who are protected from every vote and may cancel thread votes. */
  readonly isAdmin: (userId: string) => boolean;
  /** Whether this bot enforces thread moderation at all. */
  readonly threadModerationEnabled: boolean;
  readonly now?: () => number;
}

export const nowOf = (deps: Pick<ModerationVoteDeps, 'now'>): number => (deps.now ?? Date.now)();
