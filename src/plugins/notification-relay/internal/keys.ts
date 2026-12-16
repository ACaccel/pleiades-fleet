/**
 * The relay's bearer keys and what each may reach.
 *
 * `NOTIFY_API_KEY` is the shared key: it reaches every route that names no
 * callers. `NOTIFY_API_KEYS` holds one key per named caller, and a route that
 * lists `callers` accepts only their keys. A key that leaks therefore exposes
 * its own routes and nothing else, and rotating it concerns one caller.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

import type { NotificationRoute } from './config';
import { CALLER_NAME_PATTERN } from './config';

const BEARER = /^Bearer[ \t]+(\S+)[ \t]*$/i;

/** Who a request's key belongs to. */
export type Caller =
  { readonly kind: 'shared' } | { readonly kind: 'named'; readonly name: string };

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Parse `NOTIFY_API_KEYS`: comma-separated `name=key` pairs. Throws on a
 * malformed pair, a repeated name or a key shorter than `minLength`; the
 * message never contains a key.
 */
export const parseCallerKeys = (
  raw: string | undefined,
  minLength: number,
): ReadonlyMap<string, string> => {
  const keys = new Map<string, string>();
  for (const pair of (raw ?? '').split(',')) {
    if (pair.trim().length === 0) continue;
    const separator = pair.indexOf('=');
    const name = pair.slice(0, Math.max(separator, 0)).trim();
    const key = pair.slice(separator + 1).trim();
    if (separator < 0 || !CALLER_NAME_PATTERN.test(name)) {
      throw new Error('NOTIFY_API_KEYS must be comma-separated name=key pairs');
    }
    if (keys.has(name)) throw new Error(`NOTIFY_API_KEYS names caller ${name} twice`);
    if (key.length < minLength || /\s/.test(key)) {
      throw new Error(
        `NOTIFY_API_KEYS: the key of caller ${name} needs at least ${minLength} characters and no spaces`,
      );
    }
    keys.set(name, key);
  }
  return keys;
};

/**
 * Build the check that names the caller behind an `Authorization` header.
 * Every key is hashed and compared on every request, so the time taken
 * reveals neither a key's length nor which caller a guess came close to.
 * Throws when two callers would share one key, which would make the caller
 * ambiguous.
 */
export const createCallerCheck = (
  shared: string | undefined,
  named: ReadonlyMap<string, string>,
): ((header: string | undefined) => Caller | undefined) => {
  const known: { readonly expected: Buffer; readonly caller: Caller }[] = [];
  const seen = new Set<string>();
  const add = (key: string, caller: Caller): void => {
    if (seen.has(key)) throw new Error('notification relay keys must differ from one another');
    seen.add(key);
    known.push({ expected: digest(key), caller });
  };
  if (shared !== undefined) add(shared, { kind: 'shared' });
  for (const [name, key] of named) add(key, { kind: 'named', name });

  return (header) => {
    const token = header === undefined ? undefined : BEARER.exec(header)?.[1];
    const given = digest(token ?? '');
    let match: Caller | undefined;
    for (const { expected, caller } of known) {
      if (timingSafeEqual(given, expected) && token !== undefined) match = caller;
    }
    return match;
  };
};

/** Whether the caller may post to the route. */
export const mayUseRoute = (caller: Caller, route: NotificationRoute): boolean =>
  route.callers === undefined
    ? caller.kind === 'shared'
    : caller.kind === 'named' && route.callers.includes(caller.name);
