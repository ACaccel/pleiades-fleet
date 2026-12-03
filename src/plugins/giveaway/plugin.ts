/**
 * GiveawayPlugin — rebuilds draw jobs on startup and guild database
 * recovery, and drops pending card redraws on shutdown, through the
 * service the handlers share in `application/giveaway`.
 */
import { GIVEAWAY_CARD_PREFIX, rebootGiveawayJobs } from '../../application/giveaway/giveaway';
import type { Plugin } from '../../core/plugin';
import { createJobRebootPlugin, scheduledDeps } from '../job-reboot';

export const createGiveawayPlugin = (): Plugin =>
  createJobRebootPlugin({
    id: 'giveaway',
    reboot: (ctx, guildId) => rebootGiveawayJobs(scheduledDeps(ctx), guildId),
    missing: 'scheduled jobs may be missing',
    cardPrefixes: [GIVEAWAY_CARD_PREFIX],
  });
