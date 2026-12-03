/**
 * AnnouncementPlugin — reschedules stored `/announce` posts on startup and
 * guild database recovery, through the service the handlers share in
 * `application/announcement`.
 */
import { rebootAnnouncements } from '../../application/announcement/service';
import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Plugin } from '../../core/plugin';
import { createJobRebootPlugin, scheduledDeps } from '../job-reboot';

interface AnnouncementPluginOptions {
  readonly botId: string;
  readonly settings: GuildSettingsRuntime | undefined;
  readonly isAdmin: (userId: string) => boolean;
}

export const createAnnouncementPlugin = (options: AnnouncementPluginOptions): Plugin =>
  createJobRebootPlugin({
    id: 'announcement',
    reboot: (ctx, guildId) => rebootAnnouncements({ ...scheduledDeps(ctx), ...options }, guildId),
    missing: 'scheduled announcements may be missing',
  });
