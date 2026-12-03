/**
 * TempRolePlugin — rebuilds expiry jobs on startup and guild database
 * recovery, through the service the `/role temp` actions share in
 * `application/temp-role`.
 */
import { rebootTempRoleJobs } from '../../application/temp-role/temp-role';
import type { Plugin } from '../../core/plugin';
import { createJobRebootPlugin, scheduledDeps } from '../job-reboot';

export const createTempRolePlugin = (): Plugin =>
  createJobRebootPlugin({
    id: 'temp-role',
    reboot: (ctx, guildId) => rebootTempRoleJobs(scheduledDeps(ctx), guildId),
    missing: 'expiry jobs may be missing',
  });
