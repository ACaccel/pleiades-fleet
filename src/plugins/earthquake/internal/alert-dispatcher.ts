/**
 * Delivers early-warning alerts to every guild's opted-in alert channel and
 * folds the CWA's updated alerts for one quake into the first messages.
 *
 * An alert joins the open event when it arrives within
 * {@link EVENT_WINDOW_MS} of that event's latest alert and its epicenter lies
 * within {@link SAME_EVENT_DISTANCE_KM} of the event's latest epicenter;
 * otherwise it starts a new event. A new event posts a pair per guild: a
 * plain-text line, which alone may ping and is what a mobile push shows, then
 * a Components V2 card with the details that pings nobody. An update edits
 * both, which never pings. The role is pinged from the operator's threshold
 * (`earthquake_alert.ping_min_local_intensity`): when an update is the
 * event's first alert at that threshold, each guild with an alert role
 * also gets one short reply line that pings it.
 *
 * Time matters more than the pairing rule here: the line goes out first and
 * stays even when the card cannot be sent, because the line alone still
 * warns. A missing card is sent again on the next update.
 *
 * Alerts are processed one at a time, so racing updates cannot post twice.
 * Event state lives in memory only: after a restart the next alert posts a
 * new pair.
 */
import { type Client, type Message, type SendableChannels } from 'discord.js';

import type { Translator } from '../../../core/i18n';
import { logError, type ErrorLogContext, type Logger } from '../../../core/logger';
import type { Clock } from '../../../core/time';
import type { GuildSettingsRuntime } from '../../../core/guild-settings';
import type { UsageRecorder } from '../../../application/usage';
import { v2Edit, v2Message } from '../../../infra/discord/v2';
import { isUnknownMessageError } from '../../../infra/discord/unknown-resource';
import { resolveEarthquakeDestination } from './destination';
import {
  isPingWorthy,
  renderAlertCard,
  renderAlertLine,
  renderUpgradeContent,
} from './alert-message';
import type { EarthquakeAlert, Intensity } from './alert-request';

/** Longest gap between two alerts of one quake. */
export const EVENT_WINDOW_MS = 3 * 60_000;
/** Largest epicenter shift between two alerts of one quake. */
const SAME_EVENT_DISTANCE_KM = 100;

const EARTH_RADIUS_KM = 6371;

/** `logError` context for one guild's alert delivery step. */
const ALERT_FAILED = (message: string): ErrorLogContext => ({ component: 'earthquake', message });

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Great-circle (haversine) distance between two points, in kilometres. */
export const distanceKm = (
  a: { readonly lat: number; readonly lon: number },
  b: { readonly lat: number; readonly lon: number },
): number => {
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** One guild's line and card within an event. */
interface GuildAlert {
  readonly channelId: string;
  readonly line: Pick<Message, 'edit' | 'reply'>;
  /** `undefined` while the card could not be sent; the next update sends it again. */
  card: Pick<Message, 'edit' | 'delete'> | undefined;
  /** The role mentioned in the line, kept on edits so the text stays stable. */
  readonly mentionRoleId: string | undefined;
}

interface AlertEvent {
  lat: number;
  lon: number;
  lastAlertAt: number;
  pinged: boolean;
  readonly guilds: Map<string, GuildAlert>;
}

type DispatchOutcome =
  | {
      readonly kind: 'delivered';
      /** `false` when the alert updated the open event. */
      readonly created: boolean;
      /** Whether any guild's role was pinged for this alert. */
      readonly pinged: boolean;
      /** Guilds whose alert message was posted or edited. */
      readonly guilds: number;
    }
  | { readonly kind: 'not_ready' };

export interface AlertDispatcherDeps {
  readonly client: Client;
  readonly translator: Pick<Translator, 't'>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Lowest local intensity that pings the guild's alert role. */
  readonly pingThreshold: Intensity;
  /** Each server's opt-in destination; without it nothing is delivered. */
  readonly settings: GuildSettingsRuntime | undefined;
  /** Counts each newly posted alert as `earthquake:alert`; updates are not counted. */
  readonly usage?: UsageRecorder;
}

export interface AlertDispatcher {
  dispatch(alert: EarthquakeAlert): Promise<DispatchOutcome>;
}

export const createAlertDispatcher = (deps: AlertDispatcherDeps): AlertDispatcher => {
  const { client, translator, logger, pingThreshold } = deps;
  let current: AlertEvent | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const openEventFor = (alert: EarthquakeAlert, now: number): AlertEvent | undefined => {
    if (current === undefined || now - current.lastAlertAt > EVENT_WINDOW_MS) return undefined;
    const shift = distanceKm(current, { lat: alert.epicenterLat, lon: alert.epicenterLon });
    return shift <= SAME_EVENT_DISTANCE_KM ? current : undefined;
  };

  const dispatchUnlocked = async (alert: EarthquakeAlert): Promise<DispatchOutcome> => {
    if (!client.isReady()) return { kind: 'not_ready' };
    const now = deps.clock.now();
    const open = openEventFor(alert, now);
    const event: AlertEvent = open ?? {
      lat: alert.epicenterLat,
      lon: alert.epicenterLon,
      lastAlertAt: now,
      pinged: false,
      guilds: new Map(),
    };
    // The first alert of the event at the threshold pings; later ones only edit.
    const pingNow = isPingWorthy(alert, pingThreshold) && !event.pinged;
    const card = renderAlertCard(alert, translator, {
      pingThreshold,
      updated: open !== undefined,
      timestamp: deps.clock.nowDate(),
    });
    const lineFor = (mentionRoleId: string | undefined): string =>
      renderAlertLine(alert, translator, mentionRoleId, now);
    let delivered = 0;
    let pinged = false;

    /** Send the card, or log why not: the line already went out and stays. */
    const sendCard = async (
      guildId: string,
      channel: SendableChannels,
    ): Promise<GuildAlert['card']> => {
      try {
        return await channel.send(v2Message([card]));
      } catch (error: unknown) {
        logError(logger, guildId, error, ALERT_FAILED('alert card send failed'));
        return undefined;
      }
    };

    /** Bring the stored card up to date, sending it anew when it is missing or deleted. */
    const syncCard = async (
      guildId: string,
      channel: SendableChannels,
      record: GuildAlert,
    ): Promise<void> => {
      if (record.card !== undefined) {
        try {
          await record.card.edit(v2Edit([card]));
          return;
        } catch (error: unknown) {
          if (!isUnknownMessageError(error)) {
            logError(logger, guildId, error, ALERT_FAILED('alert card edit failed'));
            return;
          }
        }
      }
      record.card = await sendCard(guildId, channel);
    };

    const postNew = async (
      guildId: string,
      channel: SendableChannels,
      roleId: string | undefined,
    ): Promise<void> => {
      const mentionRoleId = pingNow ? roleId : undefined;
      const line = await channel.send({
        content: lineFor(mentionRoleId),
        allowedMentions: mentionRoleId === undefined ? { parse: [] } : { roles: [mentionRoleId] },
      });
      const record: GuildAlert = { line, card: undefined, mentionRoleId, channelId: channel.id };
      event.guilds.set(guildId, record);
      delivered += 1;
      deps.usage?.record(guildId, 'earthquake:alert');
      if (mentionRoleId !== undefined) pinged = true;
      record.card = await sendCard(guildId, channel);
    };

    const deliverTo = async (guildId: string): Promise<void> => {
      const destination = await resolveEarthquakeDestination(
        client,
        guildId,
        'alerts',
        deps.settings,
      );
      if (!destination) return;
      const { channel, roleId } = destination;
      const previous = event.guilds.get(guildId);
      const existing = previous?.channelId === channel.id ? previous : undefined;
      if (existing !== undefined) {
        try {
          await existing.line.edit({
            content: lineFor(existing.mentionRoleId === roleId ? roleId : undefined),
            allowedMentions: { parse: [] },
          });
        } catch (error: unknown) {
          if (!isUnknownMessageError(error)) throw error;
          logger.info({ guildId }, 'earthquake alert: line was deleted; posting anew');
          // The pair is replaced together, so the old card does not linger.
          await existing.card?.delete().catch(() => undefined);
          return postNew(guildId, channel, roleId);
        }
        delivered += 1;
        // The upgrade ping goes out before the card edit, which it must not wait for.
        try {
          if (pingNow && roleId !== undefined) {
            // Settings can change while the line is edited; read them again so a switched-off
            // feature, moved channel or changed role never receives the upgrade ping.
            const latest = await resolveEarthquakeDestination(
              client,
              guildId,
              'alerts',
              deps.settings,
            );
            if (latest?.channel.id === channel.id && latest.roleId === roleId) {
              await existing.line.reply({
                content: renderUpgradeContent(alert, translator, roleId),
                allowedMentions: { roles: [roleId], repliedUser: false },
              });
              pinged = true;
            }
          }
        } finally {
          await syncCard(guildId, channel, existing);
        }
        return;
      }
      await postNew(guildId, channel, roleId);
    };

    await Promise.all(
      [...client.guilds.cache.keys()].map(async (guildId) => {
        try {
          await deliverTo(guildId);
        } catch (error: unknown) {
          logError(logger, guildId, error, ALERT_FAILED('alert delivery failed'));
        }
      }),
    );

    if (pingNow) event.pinged = true;
    event.lat = alert.epicenterLat;
    event.lon = alert.epicenterLon;
    event.lastAlertAt = now;
    current = event;
    return { kind: 'delivered', created: open === undefined, pinged, guilds: delivered };
  };

  return {
    dispatch(alert) {
      const run = queue.catch(() => undefined).then(() => dispatchUnlocked(alert));
      queue = run;
      return run;
    },
  };
};
