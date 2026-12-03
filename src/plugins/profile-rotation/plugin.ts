/**
 * ProfileRotationPlugin — while a server's `/settings` profile rotation is
 * on (and today is inside its optional date range), sets the server's name
 * and icon to a random uploaded profile at a random time within the chosen
 * interval, never the same profile twice in a row. Starting a rotation
 * keeps the server's name and icon; turning it off, or leaving the date
 * range, restores them.
 *
 * The state lives in the data directory, so a restart keeps the schedule
 * and the original. A one-minute check over every server decides what is
 * due, and runs again for a server whose database recovers. Each Discord
 * edit that fails waits ten minutes, doubling up to six hours, before the
 * next attempt, so rate limits or a missing Manage Server permission never
 * cause a retry storm.
 */
import { PermissionFlagsBits, type Client, type Guild } from 'discord.js';

import { TOKENS } from '../../bot/tokens';
import { toError } from '../../core/errors';
import type { GuildSettingsSnapshot } from '../../core/guild-settings';
import type { Plugin, PluginRuntimeContext } from '../../core/plugin';
import type { GuildImageStore } from '../../infra/guild-images/store';
import {
  localDate,
  planRotation,
  retryDelay,
  rotationDelay,
  type RotationState,
} from './internal/schedule';
import { RotationStateStore } from './internal/state-store';

const PLUGIN_ID = 'profile-rotation';
const CHECK_INTERVAL_MS = 60_000;
const ICON_SIZE = 4096;

export interface ProfileRotationDeps {
  /** The bot's server settings and image store; nothing rotates without them. */
  readonly settings:
    | {
        get(guildId: string): GuildSettingsSnapshot | undefined;
        readonly images: GuildImageStore | undefined;
      }
    | undefined;
  /** The server's time zone, for the date range. */
  readonly timeZone: (guildId: string) => string;
  /** Replaces `Math.random` in tests. */
  readonly random?: () => number;
}

/** Discord's answer to a profile edit the bot may not make. */
class MissingPermissionError extends Error {
  public constructor() {
    super('The bot lacks Manage Server');
  }
}

const assertCanEdit = (guild: Guild): void => {
  if (guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild) !== true)
    throw new MissingPermissionError();
};

export const createProfileRotationPlugin = (deps: ProfileRotationDeps): Plugin => {
  const random = deps.random ?? Math.random;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking: Promise<void> | undefined;
  const busy = new Set<string>();
  /** Servers whose last check failed unexpectedly: retry time and failure count. */
  const faults = new Map<string, { readonly at: number; readonly count: number }>();

  const step = async (ctx: PluginRuntimeContext, client: Client, guildId: string) => {
    const settings = deps.settings?.get(guildId)?.settings.profileRotation;
    const images = deps.settings?.images;
    const guild = client.guilds.cache.get(guildId);
    if (!settings || !images || !guild) return;
    const store = new RotationStateStore(images);
    const state = await store.load(guildId);
    const now = ctx.clock.now();
    const plan = planRotation({
      rotation: settings,
      state,
      now,
      today: localDate(now, deps.timeZone(guildId)),
      random,
    });
    if (plan.kind === 'idle' || plan.kind === 'wait') return;
    if (plan.kind === 'start') {
      const iconUrl = guild.iconURL({ extension: 'png', size: ICON_SIZE });
      if (iconUrl !== null) await store.saveIcon(guildId, await images.download(iconUrl));
      await store.save(guildId, {
        originalName: guild.name,
        originalIcon: iconUrl !== null,
        nextAt: now + rotationDelay(settings, random),
        lastProfile: null,
        failures: 0,
      });
      ctx.logger.info({ guildId }, `${PLUGIN_ID}: started; original name and icon kept`);
      return;
    }
    const current = state as RotationState;
    try {
      assertCanEdit(guild);
      if (plan.kind === 'restore') {
        const icon = current.originalIcon ? await store.readIcon(guildId) : null;
        await guild.edit({ name: current.originalName, icon, reason: 'Profile rotation ended' });
        await store.clear(guildId);
        ctx.logger.info({ guildId }, `${PLUGIN_ID}: original name and icon restored`);
        return;
      }
      const icon = await images.read('guild-profiles', guildId, plan.profile.iconFile);
      await guild.edit({
        name: plan.profile.name,
        ...(icon ? { icon } : {}),
        reason: 'Profile rotation',
      });
      await store.save(guildId, {
        ...current,
        lastProfile: plan.profile.name,
        nextAt: now + rotationDelay(settings, random),
        failures: 0,
      });
    } catch (error) {
      const failures = current.failures + 1;
      await store.save(guildId, { ...current, failures, nextAt: now + retryDelay(failures) });
      ctx.logger.warn(
        { guildId, err: toError(error), failures },
        `${PLUGIN_ID}: ${plan.kind} failed; retrying later`,
      );
    }
  };

  /**
   * One server at a time, never two checks of one server at once. A check
   * that fails unexpectedly (an unreadable state file, a failed icon
   * download) backs off like a failed edit.
   */
  const check = async (ctx: PluginRuntimeContext, guildIds?: readonly string[]) => {
    const client = ctx.resolve(TOKENS.DiscordClient);
    for (const guildId of guildIds ?? [...client.guilds.cache.keys()]) {
      const fault = faults.get(guildId);
      if (busy.has(guildId) || (fault !== undefined && ctx.clock.now() < fault.at)) continue;
      busy.add(guildId);
      try {
        await step(ctx, client, guildId);
        faults.delete(guildId);
      } catch (error) {
        const count = (fault?.count ?? 0) + 1;
        faults.set(guildId, { at: ctx.clock.now() + retryDelay(count), count });
        ctx.logger.error({ guildId, err: toError(error) }, `${PLUGIN_ID}: check failed`);
      } finally {
        busy.delete(guildId);
      }
    }
  };

  const checkAll = (ctx: PluginRuntimeContext): void => {
    checking ??= check(ctx).finally(() => {
      checking = undefined;
    });
  };

  return {
    id: PLUGIN_ID,
    async onReady(ctx) {
      timer ??= setInterval(() => checkAll(ctx), CHECK_INTERVAL_MS);
      timer.unref();
      checkAll(ctx);
      await checking;
    },
    onGuildDatabaseReady: (ctx, guildId) => check(ctx, [guildId]),
    async onShutdown() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await checking;
    },
  };
};
