/**
 * Operator digest: a daily card (and a weekly one with health and usage
 * table images) summarising every bot's health and usage, built from the bot presence registry, each
 * guild's usage collections and each bot's file logs. The konata plugin
 * schedules and posts it; `npm run ops-digest` builds one on demand.
 */
import { ComponentType } from 'discord.js';

import { bindTranslator, type Translator } from '../../core/i18n';
import { toError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { OpsDigestKind } from '../../persistence/schemas';
import { collectDigest, type DigestSources } from './collect';
import { digestPeriod } from './period';
import { renderDailyDigest, renderWeeklyDigest, type OpsDigestMessage } from './render';
import { drawHealthTable, drawSourcesTable, drawUsageTable } from './table-image';
import { healthTable, sourcesTable, usageTable } from './tables';

export { parseOpsDigestConfig, WEEKDAYS } from './config';
export type { DigestSources } from './collect';
export { minutesOfDay, shiftDay, weekdayOf } from './period';
export type { OpsDigestMessage } from './render';

export interface BuildOpsDigestOptions {
  readonly kind: OpsDigestKind;
  /** The run's local day; the digest covers up to the day before. */
  readonly today: string;
  readonly timeZone: string;
  readonly nowMs: number;
  readonly translator: Translator;
  /** Told when a weekly table image cannot be drawn. */
  readonly logger: Logger;
}

/**
 * Build one digest card.
 *
 * @throws when the bot presence registry cannot be read or lists no bot.
 */
export const buildOpsDigest = async (
  sources: DigestSources,
  options: BuildOpsDigestOptions,
): Promise<OpsDigestMessage> => {
  const period = digestPeriod(options.kind, options.today, options.timeZone);
  const data = await collectDigest(sources, period, options.nowMs, options.logger);
  const t = bindTranslator(options.translator);
  if (options.kind === 'daily') return renderDailyDigest(data, t);
  const draw = (table: string, paint: () => Buffer): Buffer | undefined => {
    try {
      return paint();
    } catch (err: unknown) {
      options.logger.warn(
        { component: 'ops-digest', table, err: toError(err) },
        'ops-digest: table image not drawn; posting its alt text instead',
      );
      return undefined;
    }
  };
  const health = healthTable(data, t);
  const usage = usageTable(data, t);
  const proxies = sourcesTable(data, t);
  return renderWeeklyDigest(data, t, {
    sources:
      proxies === undefined
        ? undefined
        : draw('sources', () => drawSourcesTable(proxies.rows, proxies.labels)),
    health: draw('health', () => drawHealthTable(health.rows, health.labels)),
    usage:
      usage === undefined
        ? undefined
        : draw('usage', () => drawUsageTable(usage.rows, usage.labels)),
  });
};

/** The card's text displays in order, for a dry run or a test. */
export const digestText = (message: OpsDigestMessage): string => {
  const texts: string[] = [];
  const walk = (component: unknown): void => {
    const json = component as { type?: number; content?: unknown; components?: unknown[] };
    if (typeof json.content === 'string') texts.push(json.content);
    if (json.type === ComponentType.MediaGallery) texts.push('[image]');
    for (const child of json.components ?? []) walk(child);
  };
  for (const component of message.components) walk(component.toJSON());
  return texts.join('\n');
};
