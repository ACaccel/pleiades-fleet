/**
 * ActivityPlugin — rebuilds activity and roll-call jobs on startup and
 * guild database recovery, and drops their pending card redraws on
 * shutdown, through the services the handlers share. Roll calls are
 * rebuilt here too because closing one records attendance on its activity.
 */
import { ACTIVITY_CARD_PREFIX, rebootActivityJobs } from '../../application/activity/activity';
import { ROLL_CALL_CARD_PREFIX, rebootRollCalls } from '../../application/roll-call/roll-call';
import type { Plugin } from '../../core/plugin';
import { createJobRebootPlugin, scheduledDeps } from '../job-reboot';

export const createActivityPlugin = (): Plugin =>
  createJobRebootPlugin({
    id: 'activity',
    reboot: async (ctx, guildId) => {
      const deps = scheduledDeps(ctx);
      await rebootActivityJobs(deps, guildId);
      await rebootRollCalls(deps, guildId);
    },
    missing: 'scheduled jobs may be missing',
    cardPrefixes: [ACTIVITY_CARD_PREFIX, ROLL_CALL_CARD_PREFIX],
  });
