/**
 * Inspection helpers for Components V2 cards: flatten builders to JSON,
 * read the text a reader sees, and find which text a button sits beside.
 */
import { ComponentType } from 'discord.js';

interface CardComponent {
  readonly type: number;
  readonly custom_id?: string;
  readonly label?: string;
  readonly style?: number;
  readonly disabled?: boolean;
  readonly content?: string;
  readonly accent_color?: number;
  readonly components?: readonly CardComponent[];
  readonly accessory?: CardComponent;
}

const toJson = (component: unknown): CardComponent =>
  (typeof (component as { toJSON?: unknown }).toJSON === 'function'
    ? (component as { toJSON: () => unknown }).toJSON()
    : component) as CardComponent;

/** Every component of a rendered message, nested ones included, as JSON. */
const flattenCard = (components: readonly unknown[]): CardComponent[] => {
  const out: CardComponent[] = [];
  const visit = (component: unknown): void => {
    const json = toJson(component);
    out.push(json);
    for (const child of json.components ?? []) visit(child);
    if (json.accessory) visit(json.accessory);
  };
  components.forEach(visit);
  return out;
};

/** All text displays joined by newlines. */
export const cardText = (components: readonly unknown[]): string =>
  flattenCard(components)
    .filter((component) => component.type === ComponentType.TextDisplay)
    .map((component) => component.content ?? '')
    .join('\n');

/** Custom IDs of every button, in reading order. */
export const cardButtonIds = (components: readonly unknown[]): (string | undefined)[] =>
  flattenCard(components)
    .filter((component) => component.type === ComponentType.Button)
    .map((component) => component.custom_id);

/** The text of the section whose accessory is the button `customId`. */
export const textBesideButton = (
  components: readonly unknown[],
  customId: string,
): string | undefined => {
  const section = flattenCard(components).find(
    (component) =>
      component.type === ComponentType.Section && component.accessory?.custom_id === customId,
  );
  return section?.components?.map((text) => text.content ?? '').join('\n');
};

/** The accent colour of the first container. */
export const cardAccent = (components: readonly unknown[]): number | undefined =>
  flattenCard(components).find((component) => component.type === ComponentType.Container)
    ?.accent_color;
