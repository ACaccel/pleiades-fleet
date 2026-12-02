/**
 * Custom IDs of the `/help` navigation buttons, routed to `buttons/help_page`.
 *
 * - `help_page|overview`
 * - `help_page|cat|<category>|<page>`
 * - `help_page|cmd|<name>|<category or overview>|<page>`: a command's detail
 *   page, remembering the page its return button goes back to.
 */
import type { CommandCategory } from '../command';
import { CATEGORY_ORDER } from './help-model';

const PREFIX = 'help_page';

/** Where a detail page's return button leads; `undefined` is the overview. */
export interface HelpBack {
  readonly category: CommandCategory;
  readonly page: number;
}

export type HelpTarget =
  | { readonly kind: 'overview' }
  | { readonly kind: 'category'; readonly category: CommandCategory; readonly page: number }
  | { readonly kind: 'command'; readonly name: string; readonly back: HelpBack | undefined };

const OVERVIEW = 'overview';

export const encodeHelpTarget = (target: HelpTarget): string => {
  if (target.kind === 'overview') return `${PREFIX}|${OVERVIEW}`;
  if (target.kind === 'category') return `${PREFIX}|cat|${target.category}|${target.page}`;
  return `${PREFIX}|cmd|${target.name}|${target.back?.category ?? OVERVIEW}|${target.back?.page ?? 0}`;
};

const category = (value: string | undefined): CommandCategory | undefined =>
  CATEGORY_ORDER.find((candidate) => candidate === value);

const pageOf = (value: string | undefined): number => {
  const page = Number.parseInt(value ?? '', 10);
  return Number.isInteger(page) ? page : 0;
};

/** The target a button names, or `undefined` for an ID that is not (or no longer) valid. */
export const decodeHelpTarget = (customId: string): HelpTarget | undefined => {
  const [prefix, kind, first, second, third] = customId.split('|');
  if (prefix !== PREFIX) return undefined;
  if (kind === OVERVIEW) return { kind: 'overview' };
  if (kind === 'cat') {
    const chosen = category(first);
    return chosen === undefined
      ? undefined
      : { kind: 'category', category: chosen, page: pageOf(second) };
  }
  if (kind === 'cmd' && first !== undefined && first.length > 0) {
    const chosen = category(second);
    return {
      kind: 'command',
      name: first,
      back: chosen === undefined ? undefined : { category: chosen, page: pageOf(third) },
    };
  }
  return undefined;
};
