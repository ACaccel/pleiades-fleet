/**
 * CWA report fan-out. A report goes to every guild that opted into reports
 * in `/settings` as one Components V2 card and pings nobody: it arrives minutes
 * after the quake, as information, so it needs no plain-text line.
 * Early-warning alerts are delivered by `alert-dispatcher.ts`. Per-guild
 * failures are isolated and logged with the guild id.
 */
import type { Client } from 'discord.js';

import type { Translator } from '../../../core/i18n';
import { logError, type Logger } from '../../../core/logger';
import type { GuildSettingsRuntime } from '../../../core/guild-settings';
import type { UsageRecorder } from '../../../application/usage';
import { resolveEarthquakeDestination } from './destination';
import type { CwaReport } from './cwa-report';
import { v2Message } from '../../../infra/discord/v2';
import { buildReportCard } from './report-card';

/**
 * Post a CWA earthquake report to every guild that opted into reports, each
 * post counted as `earthquake:report` in its guild. The card is built once (the language is per bot, not per
 * guild) and mentions are disabled outright, so a report can never ping
 * even if upstream text happened to contain mention syntax.
 */
export const broadcastEarthquakeReport = async (
  client: Client,
  report: CwaReport,
  translator: Translator,
  logger: Logger | undefined,
  settings: GuildSettingsRuntime | undefined,
  usage?: UsageRecorder,
): Promise<void> => {
  const payload = v2Message([buildReportCard(report, translator)]);
  const guildIds = [...client.guilds.cache.keys()];
  await Promise.all(
    guildIds.map(async (guildId) => {
      try {
        const destination = await resolveEarthquakeDestination(
          client,
          guildId,
          'reports',
          settings,
        );
        if (!destination) return;
        const { channel } = destination;
        await channel.send(payload);
        usage?.record(guildId, 'earthquake:report');
      } catch (err: unknown) {
        logError(logger, guildId, err, { component: 'earthquake', message: 'report post failed' });
      }
    }),
  );
};
