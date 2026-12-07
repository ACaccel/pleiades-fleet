/**
 * GuildEventsPlugin — records message edits/deletes and role changes, and
 * mirrors them to a guild's configured `event` channel.
 *
 *   - `messageCreate`: cache attachments to disk, best-effort and never
 *     gating the message. Discord purges the CDN object almost as soon as a
 *     message is deleted, so downloading at `messageDelete` usually 404s.
 *   - `messageUpdate` / `messageDelete`: when content changed (or on delete),
 *     record the event locally and mirror a card; a delete also archives
 *     every attachment, from the cache when possible, else by download, and
 *     uploads the archived copies with the card (they outlive the CDN links).
 *   - `messageDeleteBulk`: carries no hydrated content, so it mirrors nothing;
 *     it rescues cached attachments and records one audit line per rescued
 *     message before the cache expires them.
 *   - `guildMemberUpdate`: role-delta card.
 *   - `guildCreate`: onboard the guild through {@link GuildOnboardingPort},
 *     so no plugin code reaches into `BaseBot` internals.
 *
 * The message and guild handlers live in ./handlers. Mirrored cards are
 * rendered in the guild's language by ./views; their mentions never ping.
 *
 * Rank gates disclosure only: {@link PermissionRankPolicy} may suppress the
 * `event`-channel card for a channel, but the local record (the
 * `logGuildEvent` audit line and attachment archival) runs unconditionally
 * for every non-bot guild message. Private channels are therefore fully
 * recorded server-side yet never mirrored to Discord.
 */
import { TOKENS } from '../../bot/tokens';
import type { GuildSettingsRuntime } from '../../core/guild-settings';
import type { Plugin } from '../../core/plugin';
import { logError, logGuildEvent, logSystem, type Logger } from '../../core/logger';
import { createAttachmentCache, type AttachmentCache } from '../../infra/discord';
import { parseGuildEventsConfig } from './config';
import { handleGuildCreate } from './handlers/guild-create';
import { cacheMessageAttachments } from './handlers/message-create';
import { handleMessageDelete } from './handlers/message-delete';
import { handleMessageDeleteBulk } from './handlers/message-delete-bulk';
import { handleMessageUpdate } from './handlers/message-update';
import { resolveEventChannel, safeSend, type GuildEventsDeps } from './handlers/shared';
import { roleUpdateView } from './views';

const PLUGIN_ID = 'guild-events';

/**
 * How often the expired-cache sweep runs. Hourly is fine granularity
 * against a TTL measured in hours and costs one directory walk.
 */
const CACHE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

const CACHE_SWEEP_FAILED = {
  component: 'guild-events',
  message: 'attachment cache sweep failed',
} as const;

/** Collaborators wired by the composition root / tests. */
interface CreateGuildEventsDeps {
  /**
   * Discord client id of the hosting bot. Names its attachment cache
   * tree, since every bot process shares one data directory.
   */
  readonly botId: string;
  readonly settings?: GuildSettingsRuntime;
  /**
   * Pre-delete attachment cache. Injectable (mirroring
   * `createSocialFeedPlugin`'s `platforms` seam) so tests drive the real
   * cache against a temporary directory instead of the production tree.
   */
  readonly cache?: AttachmentCache;
}

/**
 * The cache the handlers use: an injected one wins, otherwise one built
 * from config — and nothing at all when the operator disabled it, so a
 * disabled cache is an absent collaborator rather than a no-op object.
 */
const buildCache = (
  config: ReturnType<typeof parseGuildEventsConfig>,
  deps: CreateGuildEventsDeps,
  logger: Logger,
): AttachmentCache | undefined => {
  if (!config.attachment_cache.enabled) return undefined;
  return (
    deps.cache ??
    createAttachmentCache({
      ttlHours: config.attachment_cache.ttlHours,
      minFreeDiskMb: config.attachment_cache.minFreeDiskMb,
      botId: deps.botId,
      logger,
    })
  );
};

/**
 * Build the guild-events plugin from its raw `guild_events` config
 * block. Suppression is decided per event by the
 * {@link PermissionRankPolicy} resolved in `init`; the block only
 * configures the pre-delete attachment cache.
 */
export const createGuildEventsPlugin = (
  rawConfig: unknown,
  deps: CreateGuildEventsDeps,
): Plugin => {
  const config = parseGuildEventsConfig(rawConfig);
  let resolved: GuildEventsDeps | undefined;
  let sweepHandle: NodeJS.Timeout | undefined;
  let stopped = false;
  /** See the `init` contract in `core/plugin/types.ts`: unreachable. */
  const resolvedDeps = (): GuildEventsDeps => {
    if (resolved === undefined) {
      throw new TypeError('guild-events: event dispatched before init resolved dependencies');
    }
    return resolved;
  };

  return {
    id: PLUGIN_ID,

    async init(ctx): Promise<void> {
      const logger = ctx.resolve(TOKENS.Logger);
      resolved = {
        settings: deps.settings,
        registry: ctx.resolve(TOKENS.GuildRegistry),
        policy: ctx.resolve(TOKENS.PermissionRankPolicy),
        onboardingPort: ctx.resolve(TOKENS.GuildOnboardingPort),
        logger,
        cache: buildCache(config, deps, logger),
      };
    },

    /**
     * Start the TTL sweep. The first pass runs immediately so a restart
     * clears whatever expired while the bot was down, then a
     * self-rescheduling timer takes over (the `social-feed` loop
     * shape): a throw is logged and the loop always reschedules.
     */
    async onReady(ctx): Promise<void> {
      const { cache } = resolvedDeps();
      // A host that stops and restarts reuses this object; without the
      // reset the sweep would stay permanently disabled while the cache
      // kept writing.
      stopped = false;
      if (cache === undefined) {
        logSystem(ctx.logger, 'guild-events: attachment cache disabled; not sweeping');
        return;
      }
      const sweepOnce = async (): Promise<void> => {
        const removed = await cache.sweepExpired(ctx.clock.now());
        if (removed > 0) {
          logSystem(ctx.logger, `guild-events: swept ${String(removed)} expired attachment caches`);
        }
      };
      const scheduleNext = (): void => {
        if (stopped) return;
        sweepHandle = setTimeout(() => {
          void (async (): Promise<void> => {
            try {
              await sweepOnce();
            } catch (err: unknown) {
              logError(ctx.logger, null, err, CACHE_SWEEP_FAILED);
            } finally {
              scheduleNext();
            }
          })();
        }, CACHE_SWEEP_INTERVAL_MS);
      };
      try {
        await sweepOnce();
      } catch (err: unknown) {
        logError(ctx.logger, null, err, CACHE_SWEEP_FAILED);
      }
      scheduleNext();
    },

    /** Tolerates un-initialised state — see the `onShutdown` contract. */
    async onShutdown(): Promise<void> {
      stopped = true;
      if (sweepHandle !== undefined) {
        clearTimeout(sweepHandle);
        sweepHandle = undefined;
      }
    },

    events: {
      messageCreate: (_ctx, message) => {
        const { cache, logger } = resolvedDeps();
        // Fire-and-forget: the download must never delay the other
        // `messageCreate` subscribers. `store` swallows its failures.
        void cacheMessageAttachments(cache, logger, message);
      },
      messageUpdate: async (ctx, oldMessage, newMessage) => {
        await handleMessageUpdate(resolvedDeps(), ctx, oldMessage, newMessage);
      },
      messageDelete: async (ctx, message) => {
        await handleMessageDelete(resolvedDeps(), ctx, message);
      },
      messageDeleteBulk: async (_ctx, messages) => {
        const { cache, logger } = resolvedDeps();
        await handleMessageDeleteBulk(cache, logger, messages);
      },
      guildCreate: async (_ctx, guild) => {
        const { onboardingPort, logger } = resolvedDeps();
        await handleGuildCreate(onboardingPort, logger, guild);
      },
      guildMemberUpdate: async (ctx, oldMember, newMember) => {
        const { registry, logger } = resolvedDeps();
        const guildId = newMember.guild.id;
        const settings = resolvedDeps().settings;
        const eventChannel =
          settings && !settings.get(guildId)?.settings.features.guild_events.enabled
            ? undefined
            : resolveEventChannel(registry, guildId);
        const oldRoles = oldMember.roles.cache;
        const newRoles = newMember.roles.cache;
        const addedRoles = newRoles.filter((role) => !oldRoles.has(role.id));
        const removedRoles = oldRoles.filter((role) => !newRoles.has(role.id));
        if (addedRoles.size === 0 && removedRoles.size === 0) return;
        if (oldMember.partial) await oldMember.fetch();
        if (newMember.partial) await newMember.fetch();
        const addedRoleMentions = addedRoles.map((role) => `<@&${role.id}>`);
        const removedRoleMentions = removedRoles.map((role) => `<@&${role.id}>`);
        if (eventChannel !== undefined) {
          const view = roleUpdateView(
            {
              member: {
                id: newMember.user.id,
                name: newMember.user.username,
                avatarUrl: newMember.user.displayAvatarURL(),
              },
              added: [...addedRoles.keys()],
              removed: [...removedRoles.keys()],
              at: ctx.clock.now(),
            },
            ctx.translator.t.bind(ctx.translator),
          );
          await safeSend(eventChannel, view, logger, guildId, 'guild_member_update');
        }
        // Audit-log line, decoupled from the card write so a missing
        // `event` channel does not suppress the audit trail.
        logGuildEvent(
          logger,
          guildId,
          'guild_member_update',
          {
            user: newMember.user.username,
            added: addedRoleMentions,
            removed: removedRoleMentions,
          },
          newMember.guild.name,
        );
      },
    },
  };
};
