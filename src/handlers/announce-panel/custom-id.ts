/**
 * `announce|<action>|<target>|<origin>|<nonce>` custom IDs shared by the
 * `/announce` buttons, modals and select menu. `target` is a draft session
 * ID, a stored post ID or a manage page; `origin` says which view an
 * action on a stored post returns to (`c` the post card, `m<page>` manage).
 */
const ANNOUNCE_PREFIX = 'announce';

const ANNOUNCE_ACTIONS = [
  'd_submit',
  'd_edit',
  'd_more',
  'd_more_submit',
  'd_go',
  'd_cancel',
  's_edit',
  's_edit_submit',
  's_time',
  's_time_submit',
  's_now',
  's_del',
  's_del_yes',
  's_del_no',
  'm_page',
  'm_pick',
] as const;
export type AnnounceAction = (typeof ANNOUNCE_ACTIONS)[number];

export type AnnounceOrigin =
  | { readonly kind: 'card' }
  | { readonly kind: 'manage'; readonly page: number };

export interface AnnounceId {
  readonly action: AnnounceAction;
  readonly target: string;
  readonly origin: AnnounceOrigin;
  readonly nonce: string;
}

const SEGMENT = /^[\w-]*$/;

const originToken = (origin: AnnounceOrigin): string =>
  origin.kind === 'card' ? 'c' : `m${origin.page}`;

const parseOrigin = (token: string): AnnounceOrigin | undefined => {
  if (token === '' || token === 'c') return { kind: 'card' };
  const match = /^m(\d{1,3})$/.exec(token);
  return match ? { kind: 'manage', page: Number(match[1]) } : undefined;
};

export const announceId = (
  action: AnnounceAction,
  target: string,
  origin: AnnounceOrigin = { kind: 'card' },
  nonce = '',
): string => `${ANNOUNCE_PREFIX}|${action}|${target}|${originToken(origin)}|${nonce}`;

export const parseAnnounceId = (raw: string): AnnounceId | undefined => {
  if (raw.length > 100) return undefined;
  const parts = raw.split('|');
  const [prefix, action, target, origin, nonce] = parts;
  if (
    parts.length !== 5 ||
    prefix !== ANNOUNCE_PREFIX ||
    !ANNOUNCE_ACTIONS.some((candidate) => candidate === action) ||
    target === undefined ||
    target === '' ||
    origin === undefined ||
    nonce === undefined ||
    ![target, origin, nonce].every((segment) => SEGMENT.test(segment))
  )
    return undefined;
  const parsedOrigin = parseOrigin(origin);
  return parsedOrigin
    ? { action: action as AnnounceAction, target, origin: parsedOrigin, nonce }
    : undefined;
};
