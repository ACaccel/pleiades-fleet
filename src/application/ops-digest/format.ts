/**
 * Formatting shared by the digest cards and their table images: the
 * translator bound to the digest's key prefix, percentages, changes and
 * availability. Guild names are escaped only where Markdown renders them.
 */
import { escapeMarkdown } from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import type { UsageChange } from './stats';

const KEY = 'replies:ops_digest';
const GUILD_NAME_MAX = 40;

export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string;

export const translate =
  (t: BoundTranslate): Translate =>
  (key, params) =>
    t(`${KEY}.${key}`, params);

export const percent = (value: number): string => `${Math.round(value * 100)}%`;

/** `name` shortened for a card line, Markdown escaped. */
export const guildLabel = (name: string): string =>
  escapeMarkdown(name.length > GUILD_NAME_MAX ? `${name.slice(0, GUILD_NAME_MAX - 1)}…` : name);

/** `cmd:/talk` reads `/talk`, `ctx:Name` reads `Name`; other ids as stored. */
export const featureLabel = (feature: string): string => {
  const plain =
    feature.startsWith('cmd:') || feature.startsWith('ctx:') ? feature.slice(4) : feature;
  return `\`${plain.replaceAll('`', "'")}\``;
};

export const changeText = (tr: Translate, change: UsageChange): string =>
  change.kind === 'up' || change.kind === 'down'
    ? tr(`change.${change.kind}`, { percent: change.percent })
    : tr(`change.${change.kind}`);

export const changeDirection = (change: UsageChange): 'up' | 'down' | 'flat' =>
  change.kind === 'up' || change.kind === 'new' ? 'up' : change.kind === 'down' ? 'down' : 'flat';

/** Availability with one decimal, rounded down so 99.96% never reads 100%. */
export const availabilityText = (value: number): string =>
  value >= 0.99995 ? '100%' : `${(Math.floor(value * 1000) / 10).toFixed(1)}%`;

export const list = (tr: Translate, items: readonly string[]): string =>
  items.join(tr('separator'));
