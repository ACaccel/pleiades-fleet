/**
 * Operator digest: a daily card (and a weekly one) summarising every bot's
 * health and per-guild usage, built from the bot presence registry, each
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
import { renderDailyDigest, renderWeeklyDigest, tableRows, type OpsDigestMessage } from './render';
import { drawGuildTable } from './table-image';

export { parseOpsDigestConfig, WEEKDAYS } from './config';
export type { DigestSources } from './collect';
export { minutesOfDay, shiftDay, weekdayOf } from './period';
export type { OpsDigestMessage } from './render';

/** Rows the table image shows; the text lines list every guild. */
const TABLE_ROWS = 20;

export interface BuildOpsDigestOptions {
  readonly kind: OpsDigestKind;
  /** The run's local day; the digest covers up to the day before. */
  readonly today: string;
  readonly timeZone: string;
  readonly nowMs: number;
  readonly translator: Translator;
  /** Told when the weekly table image cannot be drawn. */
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
  const data = await collectDigest(sources, period, options.nowMs);
  const t = bindTranslator(options.translator);
  if (options.kind === 'daily') return renderDailyDigest(data, t);
  let image: Buffer | undefined;
  const rows = tableRows(data, t).slice(0, TABLE_ROWS);
  if (rows.length > 0) {
    try {
      const label = (key: string): string => t(`replies:ops_digest.table.${key}`);
      image = drawGuildTable(rows, {
        guild: label('guild'),
        bot: label('bot'),
        reach: label('reach'),
        retention: label('retention'),
        uses: label('uses'),
        trend: label('trend'),
        caption: label('caption'),
        none: t('replies:ops_digest.none'),
      });
    } catch (err: unknown) {
      options.logger.warn(
        { component: 'ops-digest', err: toError(err) },
        'ops-digest: guild table image not drawn; posting the text only',
      );
    }
  }
  return renderWeeklyDigest(data, t, image);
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
