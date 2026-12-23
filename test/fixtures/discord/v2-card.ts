/**
 * Inspection helpers for Components V2 payloads and cards: flatten the
 * component tree once, then read the text a reader sees, find buttons and
 * their neighbouring text, and assert a message stays inside Discord's
 * limits (every nested component counts; only text display content counts
 * toward the text limit).
 *
 * Two entry shapes read the same tree: the `components` array of a rendered
 * card (`cardText`, `cardButtonIds`, `cardAccent`, `texts`, `ofType`) and a
 * whole message payload (`v2Text`, `v2Buttons`, `v2Accent`, `v2Galleries`).
 */
import { ComponentType, MessageFlags, type APIButtonComponentWithCustomId } from 'discord.js';
import { expect } from 'vitest';

/** Discord's limits for one Components V2 message. */
const V2_LIMITS = { components: 40, text: 4000 } as const;

export interface ComponentJson {
  readonly type: number;
  readonly custom_id?: string;
  readonly content?: string;
  readonly url?: string;
  readonly label?: string;
  readonly style?: number;
  readonly disabled?: boolean;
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

/** The part of a message payload the readers look at. */
interface V2Payload {
  readonly components?: readonly unknown[];
}

const toJson = (component: unknown): ComponentJson =>
  (typeof (component as Partial<Serializable>).toJSON === 'function'
    ? (component as Serializable).toJSON()
    : component) as ComponentJson;

/** Every component in document order, nested ones included, as JSON. */
const flatten = (components: readonly unknown[] = []): ComponentJson[] =>
  components.flatMap((component) => {
    const json = toJson(component);
    return [
      json,
      ...flatten(json.components),
      ...(json.accessory === undefined ? [] : flatten([json.accessory])),
    ];
  });

/** The top-level components of a payload as plain JSON. */
export const topLevel = (payload: V2Payload): ComponentJson[] =>
  (payload.components ?? []).map(toJson);

/** Every component of one type, in document order. */
export const ofType = (components: readonly unknown[], type: ComponentType): ComponentJson[] =>
  flatten(components).filter((component) => component.type === (type as number));

/** All text display contents, in order. */
export const texts = (components: readonly unknown[]): string[] =>
  ofType(components, ComponentType.TextDisplay).map((component) => component.content ?? '');

/** All text displays joined by newlines. */
export const cardText = (components: readonly unknown[]): string => texts(components).join('\n');

/** Custom IDs of every button, in reading order. */
export const cardButtonIds = (components: readonly unknown[]): (string | undefined)[] =>
  ofType(components, ComponentType.Button).map((component) => component.custom_id);

/** The text of the section whose accessory is the button `customId`. */
export const textBesideButton = (
  components: readonly unknown[],
  customId: string,
): string | undefined => {
  const section = ofType(components, ComponentType.Section).find(
    (component) => component.accessory?.custom_id === customId,
  );
  return section?.components?.map((text) => text.content ?? '').join('\n');
};

/** The accent colour of the first container. */
export const cardAccent = (components: readonly unknown[]): number | undefined =>
  ofType(components, ComponentType.Container)[0]?.accent_color;

/** The text of every text display in a payload, joined by newlines. */
export const v2Text = (payload: V2Payload | undefined): string =>
  cardText(payload?.components ?? []);

/** Every button with a custom ID in a payload, in order. */
export const v2Buttons = (payload: V2Payload | undefined): APIButtonComponentWithCustomId[] =>
  ofType(payload?.components ?? [], ComponentType.Button).filter(
    (component) => 'custom_id' in component,
  ) as unknown as APIButtonComponentWithCustomId[];

/** The accent colour of a payload's first container. */
export const v2Accent = (payload: V2Payload | undefined): number | undefined =>
  cardAccent(payload?.components ?? []);

/** Each media gallery's items (URL and description) in a payload, in order. */
export const v2Galleries = (
  payload: V2Payload | undefined,
): { url: string; description: string | undefined }[][] =>
  ofType(payload?.components ?? [], ComponentType.MediaGallery).map((gallery) =>
    (gallery.items ?? []).map((item) => ({
      url: item.media.url,
      description: item.description,
    })),
  );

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
