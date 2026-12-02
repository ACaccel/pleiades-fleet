/**
 * Components V2 message limits and limit-aware joining.
 *
 * A V2 message is rejected outright when it holds more than
 * {@link V2_MAX_COMPONENTS} components (nested ones included) or more than
 * {@link V2_MAX_TEXT_LENGTH} characters across its text displays, so a
 * renderer must degrade to an "N more" line before reaching either.
 */
import type { APIMessageTopLevelComponent, JSONEncodable } from 'discord.js';

export const V2_MAX_COMPONENTS = 40;
export const V2_MAX_TEXT_LENGTH = 4000;

type ComponentLike =
  | APIMessageTopLevelComponent
  | JSONEncodable<APIMessageTopLevelComponent>
  | Readonly<Record<string, unknown>>;

const toJson = (component: ComponentLike): Readonly<Record<string, unknown>> => {
  const encodable = component as { toJSON?: () => unknown };
  return (typeof encodable.toJSON === 'function' ? encodable.toJSON() : component) as Readonly<
    Record<string, unknown>
  >;
};

const children = (component: Readonly<Record<string, unknown>>): readonly ComponentLike[] => {
  const nested: ComponentLike[] = [];
  if (Array.isArray(component.components))
    nested.push(...(component.components as ComponentLike[]));
  if (component.accessory !== undefined && component.accessory !== null)
    nested.push(component.accessory as ComponentLike);
  return nested;
};

const walk = (
  components: readonly ComponentLike[],
  visit: (component: Readonly<Record<string, unknown>>) => void,
): void => {
  for (const component of components) {
    const json = toJson(component);
    visit(json);
    walk(children(json), visit);
  }
};

/** Every component Discord counts against {@link V2_MAX_COMPONENTS}, nested ones included. */
export const countV2Components = (components: readonly ComponentLike[]): number => {
  let count = 0;
  walk(components, () => count++);
  return count;
};

/** Characters across every text display, the quantity {@link V2_MAX_TEXT_LENGTH} bounds. */
export const v2TextLength = (components: readonly ComponentLike[]): number => {
  let length = 0;
  walk(components, (component) => {
    if (typeof component.content === 'string') length += component.content.length;
  });
  return length;
};

interface JoinWithinLimitOptions {
  /** Upper bound for the joined result, including the overflow line. */
  readonly maxLength: number;
  /** The line that replaces `hidden` lines that did not fit. */
  readonly more: (hidden: number) => string;
  readonly separator?: string;
}

/**
 * Join whole lines while the result fits `maxLength`, replacing the rest
 * with one {@link JoinWithinLimitOptions.more} line. Lines are never cut,
 * so markup and mentions stay intact.
 */
export const joinWithinLimit = (
  lines: readonly string[],
  { maxLength, more, separator = '\n' }: JoinWithinLimitOptions,
): string => {
  const shown: string[] = [];
  for (const line of lines) {
    const hiddenAfter = lines.length - shown.length - 1;
    const candidate = [...shown, line, ...(hiddenAfter > 0 ? [more(hiddenAfter)] : [])].join(
      separator,
    );
    if (candidate.length > maxLength) break;
    shown.push(line);
  }
  const hidden = lines.length - shown.length;
  if (hidden > 0) {
    const overflow = more(hidden);
    if ([...shown, overflow].join(separator).length <= maxLength) shown.push(overflow);
  }
  return shown.join(separator);
};

/**
 * Keep the leading items whose summed cost fits `budget`; the caller shows
 * `hidden` as an "N more" line. Use it to bound sections against
 * {@link V2_MAX_COMPONENTS}.
 */
export const takeWithinBudget = <T>(
  items: readonly T[],
  budget: number,
  cost: (item: T) => number,
): { readonly shown: readonly T[]; readonly hidden: number } => {
  const shown: T[] = [];
  let used = 0;
  for (const item of items) {
    const next = used + cost(item);
    if (next > budget) break;
    used = next;
    shown.push(item);
  }
  return { shown, hidden: items.length - shown.length };
};
