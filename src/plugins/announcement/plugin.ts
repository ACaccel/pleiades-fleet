/**
 * AnnouncementPlugin — reschedules stored `/announce` posts on startup and
 * guild database recovery, through the service the handlers share in
 * `application/announcement`.
 */
import { TOKENS } from '../../bot/tokens';
import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Plugin, PluginRuntimeContext } from '../../core/plugin';
import type { AnnouncementDeps } from '../../application/announcement/deps';
import { rebootAnnouncements } from '../../application/announcement/service';
import { toError } from '../../core/errors';

const PLUGIN_ID = 'announcement';
const PLUGIN_VERSION = '1.0.0';

interface AnnouncementPluginOptions {
  readonly botId: string;
  readonly settings: GuildSettingsRuntime | undefined;
  readonly isAdmin: (userId: string) => boolean;
}

export const createAnnouncementPlugin = (options: AnnouncementPluginOptions): Plugin => {
  const rebuild = async (ctx: PluginRuntimeContext, guildId?: string): Promise<void> => {
    try {
      const deps: AnnouncementDeps = {
        client: ctx.resolve(TOKENS.DiscordClient),
        botId: options.botId,
        registry: ctx.resolve(TOKENS.GuildRegistry),
        jobMap: ctx.resolve(TOKENS.JobMap),
        logger: ctx.logger,
        translator: ctx.translator,
        settings: options.settings,
        isAdmin: options.isAdmin,
      };
      await rebootAnnouncements(deps, guildId);
    } catch (err: unknown) {
      ctx.logger.error(
        { err: toError(err) },
        'announcement: reboot failed; scheduled announcements may be missing',
      );
    }
  };
  return {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    onReady: (ctx) => rebuild(ctx),
    onGuildDatabaseReady: (ctx, guildId) => rebuild(ctx, guildId),
  };
};
