/**
 * One-off: copy each Nijika guild's deployment earthquake routing
 * (`guilds.<id>.channels.earthquake` and `guilds.<id>.roles.earthquake` in
 * `config.json`) into that guild's `/settings` earthquake section, which is
 * all a release without the deployment routing reads.
 *
 * Dry run by default; `--apply` writes. Idempotent: a guild whose settings
 * already name a channel keeps it, so a manager's choice is never replaced
 * and a second run changes nothing. A feed is switched on only when this
 * deployment runs it (`EARTHQUAKE_ALERT_PORT`, `CWA_API_KEY`), as Nijika did.
 *
 * Usage (from a checkout, with Nijika's environment loaded):
 *   node scripts/runtime.mjs exec ts-node tools/migration/one-off/nijika-earthquake.ts \
 *     [--config <nijika config.json>] [--apply]
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { defaultBotConfigFile } from '../../../src/bot/bot-files';
import { readBotConfigFile } from '../../../src/core/config';
import { botEnv, openSettingsAccess, report, type StoredSettings } from './settings-access';

const snowflake = z.string().regex(/^\d{17,20}$/);

/** Only the retired keys are read; the rest of the file may have any shape. */
const routingSchema = z.object({
  guilds: z
    .record(
      z.string(),
      z.object({
        channels: z.object({ earthquake: snowflake.optional() }).loose().optional(),
        roles: z.object({ earthquake: snowflake.optional() }).loose().optional(),
      }),
    )
    .optional(),
});

/** One guild's deployment routing. */
export interface EarthquakeRouting {
  readonly guildId: string;
  readonly channelId: string;
  readonly roleId: string | undefined;
}

/** The stored `/settings` earthquake section. */
export interface EarthquakeSection {
  readonly alertsEnabled: boolean;
  readonly reportsEnabled: boolean;
  readonly channelId: string | null;
  readonly roleId: string | null;
}

/** Which feeds this deployment runs. */
export interface EarthquakeFeeds {
  readonly alerts: boolean;
  readonly reports: boolean;
}

export type EarthquakePlan =
  | { readonly kind: 'write'; readonly section: EarthquakeSection }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'kept'; readonly channelId: string };

/** The guilds whose deployment config routes earthquakes to a channel. */
export const routingFrom = (config: unknown): EarthquakeRouting[] =>
  Object.entries(routingSchema.parse(config).guilds ?? {}).flatMap(([guildId, guild]) => {
    const channelId = guild.channels?.earthquake;
    return channelId === undefined ? [] : [{ guildId, channelId, roleId: guild.roles?.earthquake }];
  });

/**
 * The settings that reproduce `routing`. A section that already names
 * another channel is a manager's choice and is kept.
 */
export const planEarthquake = (
  routing: EarthquakeRouting,
  current: EarthquakeSection,
  feeds: EarthquakeFeeds,
): EarthquakePlan => {
  if (current.channelId !== null && current.channelId !== routing.channelId)
    return { kind: 'kept', channelId: current.channelId };
  const section: EarthquakeSection = {
    alertsEnabled: current.alertsEnabled || feeds.alerts,
    reportsEnabled: current.reportsEnabled || feeds.reports,
    channelId: routing.channelId,
    roleId: current.roleId ?? routing.roleId ?? null,
  };
  return JSON.stringify(section) === JSON.stringify(current)
    ? { kind: 'unchanged' }
    : { kind: 'write', section };
};

const sectionOf = (stored: StoredSettings): EarthquakeSection =>
  z
    .object({
      alertsEnabled: z.boolean(),
      reportsEnabled: z.boolean(),
      channelId: z.string().nullable(),
      roleId: z.string().nullable(),
    })
    .parse(stored.settings.earthquake);

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: { apply: { type: 'boolean', default: false }, config: { type: 'string' } },
  });
  const file = values.config ?? readBotConfigFile(defaultBotConfigFile('nijika'));
  const routing = routingFrom(JSON.parse(readFileSync(file, 'utf8')));
  const env = botEnv('nijika');
  if (env.MONGO_URI === undefined) throw new Error('MONGO_URI is not set for nijika');
  const feeds = {
    alerts: env.EARTHQUAKE_ALERT_PORT !== undefined,
    reports: env.CWA_API_KEY !== undefined,
  };
  report(`${values.apply ? 'Applying' : 'Dry run'}: ${String(routing.length)} guild(s) in ${file}`);
  const access = await openSettingsAccess(env.MONGO_URI, env.CLIENT_ID);
  try {
    for (const entry of routing) {
      const stored = await access.read(entry.guildId);
      if (stored === undefined) {
        report(`${entry.guildId}: no settings yet; start Nijika once, then run this again`);
        continue;
      }
      const plan = planEarthquake(entry, sectionOf(stored), feeds);
      if (plan.kind === 'kept') {
        report(`${entry.guildId}: kept the channel ${plan.channelId} chosen in /settings`);
        continue;
      }
      if (plan.kind === 'unchanged') {
        report(`${entry.guildId}: already migrated`);
        continue;
      }
      report(`${entry.guildId}: earthquake -> ${JSON.stringify(plan.section)}`);
      if (!values.apply) continue;
      const current = sectionOf(stored);
      const changed = Object.fromEntries(
        (Object.keys(plan.section) as (keyof EarthquakeSection)[])
          .filter((key) => plan.section[key] !== current[key])
          .map((key) => [`earthquake.${key}`, plan.section[key]]),
      );
      const written = await access.write(
        entry.guildId,
        stored,
        changed,
        'migration-nijika-earthquake',
      );
      report(`${entry.guildId}: ${written ? 'written' : 'changed meanwhile; run again'}`);
    }
  } finally {
    await access.close();
  }
};

if (require.main === module) {
  main().catch((error: unknown) => {
    // last-resort: the tool's only output channel for a fatal error.
    console.error(error);
    process.exitCode = 1;
  });
}
