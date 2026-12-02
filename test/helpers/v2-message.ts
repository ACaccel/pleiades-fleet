/**
 * Inspection helpers for Components V2 payloads: flatten the component tree,
 * count components and text the way Discord's limits do (every nested
 * component counts; only text display content counts toward the text limit).
 */
import { ComponentType, MessageFlags } from 'discord.js';
import { expect } from 'vitest';

/** Discord's limits for one Components V2 message. */
const V2_LIMITS = { components: 40, text: 4000 } as const;

export interface ComponentJson {
  readonly type: number;
  readonly content?: string;
  readonly url?: string;
  readonly label?: string;
  readonly style?: number;
  readonly accent_color?: number;
  readonly media?: { readonly url: string };
  readonly items?: readonly {
    readonly media: { readonly url: string };
    readonly description?: string;
  }[];
  readonly components?: readonly ComponentJson[];
  readonly accessory?: ComponentJson;
}

interface Serializable {
  toJSON(): unknown;
}

/** The top-level components of a payload as plain JSON. */
export const topLevel = (payload: { readonly components?: readonly unknown[] }): ComponentJson[] =>
  (payload.components ?? []).map((component) =>
    typeof (component as Serializable).toJSON === 'function'
      ? ((component as Serializable).toJSON() as ComponentJson)
      : (component as ComponentJson),
  );

/** Every component in document order, nested ones included. */
const flatten = (components: readonly ComponentJson[]): ComponentJson[] =>
  components.flatMap((component) => [
    component,
    ...flatten(component.components ?? []),
    ...(component.accessory === undefined ? [] : [component.accessory]),
  ]);

/** All text display contents, in order. */
export const texts = (components: readonly ComponentJson[]): string[] =>
  flatten(components)
    .filter((component) => component.type === (ComponentType.TextDisplay as number))
    .map((component) => component.content ?? '');

export const ofType = (
  components: readonly ComponentJson[],
  type: ComponentType,
): ComponentJson[] =>
  flatten(components).filter((component) => component.type === (type as number));

/** Asserts the payload is a V2 message inside Discord's limits; returns its components. */
export const expectV2Payload = (payload: {
  readonly components?: readonly unknown[];
  readonly flags?: unknown;
  readonly content?: unknown;
  readonly embeds?: unknown;
}): ComponentJson[] => {
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
  expect(payload.content).toBeUndefined();
  expect(payload.embeds).toBeUndefined();
  const components = topLevel(payload);
  expect(flatten(components).length).toBeLessThanOrEqual(V2_LIMITS.components);
  expect(texts(components).join('').length).toBeLessThanOrEqual(V2_LIMITS.text);
  return components;
};
