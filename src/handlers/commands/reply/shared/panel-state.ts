/**
 * State of the private `/reply list` panel, carried in its button custom
 * IDs: `reply_panel|<filter>|<page>|<op>|<target>`. The type menu
 * (`reply_panel_filter`) carries an encoded filter as each option value.
 *
 * A keyword can fill a custom ID on its own, so a keyword filter travels
 * as a short digest that the press resolves against the guild's keywords.
 */
import { createHash } from 'node:crypto';

import { decodeId, encodeId } from '../../../../infra/discord/custom-id';
import type { ReplyFilter } from '../../../../persistence/repositories/reply.repo';

const REPLY_PANEL = 'reply_panel';

/** `p` shows a page, `d` asks to delete `target`, `y` deletes it, `n` cancels the question. */
type PanelOp = 'p' | 'd' | 'y' | 'n';

/** A filter as stored in a custom ID: `all`, `random`, `keyword` or `k.<digest>`. */
export type EncodedFilter = string;

export interface PanelPress {
  readonly filter: EncodedFilter;
  /** Zero-based; the view clamps it. */
  readonly page: number;
  readonly op: PanelOp;
  /** The entry `_id` the op acts on; `-` for none. */
  readonly target: string;
}

const KEYWORD_PREFIX = 'k.';
const FILTER = /^(all|random|keyword|k\.[A-Za-z0-9_-]{12})$/u;
const PAGE = /^-?\d{1,4}$/u;
const TARGET = /^([0-9a-f]{24}|-)$/u;
const OPS: readonly PanelOp[] = ['p', 'd', 'y', 'n'];

const digest = (keyword: string): string =>
  createHash('sha256').update(keyword).digest('base64url').slice(0, 12);

export const encodeFilter = (filter: ReplyFilter): EncodedFilter => {
  if (filter.type === undefined) return 'all';
  if (filter.type === 'random') return 'random';
  return filter.input === undefined ? 'keyword' : `${KEYWORD_PREFIX}${digest(filter.input)}`;
};

/**
 * The filter `encoded` stands for. A keyword digest no current keyword
 * matches resolves to a filter nothing matches (its entries are gone).
 */
export const decodeFilter = (
  encoded: EncodedFilter,
  keywords: readonly string[],
): ReplyFilter | 'gone' => {
  if (encoded === 'random' || encoded === 'keyword') return { type: encoded };
  if (!encoded.startsWith(KEYWORD_PREFIX)) return {};
  const wanted = encoded.slice(KEYWORD_PREFIX.length);
  const input = keywords.find((keyword) => digest(keyword) === wanted);
  return input === undefined ? 'gone' : { type: 'keyword', input };
};

/** Whether `value` is an encoded filter, as a menu value must be. */
export const isPanelFilter = (value: string): value is EncodedFilter => FILTER.test(value);

/** Whether `encoded` names one keyword, which the press must resolve. */
export const isKeywordFilter = (encoded: EncodedFilter): boolean =>
  encoded.startsWith(KEYWORD_PREFIX);

export const encodePanelId = (press: PanelPress): string =>
  encodeId(REPLY_PANEL, press.filter, press.page, press.op, press.target);

/** The press a custom ID encodes, or `undefined` for a malformed or foreign one. */
export const decodePanelId = (customId: string): PanelPress | undefined => {
  const parts = decodeId(customId, REPLY_PANEL, 4);
  if (parts === undefined) return undefined;
  const [filter, page, op, target] = parts;
  if (!FILTER.test(filter) || !PAGE.test(page) || !TARGET.test(target)) return undefined;
  const known = OPS.find((candidate) => candidate === op);
  if (known === undefined || (known !== 'p' && target === '-')) return undefined;
  return { filter, page: Number(page), op: known, target };
};
