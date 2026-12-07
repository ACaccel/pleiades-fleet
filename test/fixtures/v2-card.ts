/**
 * Readers for Components V2 payloads built with discord.js builders: every
 * nested component, the text a reader sees and the buttons, in order.
 */
import { ComponentType, type APIButtonComponentWithCustomId } from 'discord.js';

type Json = Readonly<Record<string, unknown>>;

interface V2Payload {
  readonly components?: readonly unknown[];
}

const toJson = (component: unknown): Json => {
  const encodable = component as { toJSON?: () => unknown };
  return (typeof encodable.toJSON === 'function' ? encodable.toJSON() : component) as Json;
};

/** Every component in document order, nested ones included. */
const flattenV2 = (components: readonly unknown[] = []): Json[] =>
  components.flatMap((component) => {
    const json = toJson(component);
    const nested = [
      ...(Array.isArray(json.components) ? (json.components as unknown[]) : []),
      ...(json.accessory ? [json.accessory] : []),
    ];
    return [json, ...flattenV2(nested)];
  });

/** The text of every text display, joined by newlines. */
export const v2Text = (payload: V2Payload | undefined): string =>
  flattenV2(payload?.components)
    .filter((component) => component.type === ComponentType.TextDisplay)
    .map((component) => String(component.content))
    .join('\n');

/** Every button with a custom ID, in order. */
export const v2Buttons = (payload: V2Payload | undefined): APIButtonComponentWithCustomId[] =>
  flattenV2(payload?.components).filter(
    (component) => component.type === ComponentType.Button && 'custom_id' in component,
  ) as unknown as APIButtonComponentWithCustomId[];

/** The accent colour of the first container. */
export const v2Accent = (payload: V2Payload | undefined): number | undefined =>
  flattenV2(payload?.components).find((component) => component.type === ComponentType.Container)
    ?.accent_color as number | undefined;

/** Each media gallery's items (URL and description), in order. */
export const v2Galleries = (
  payload: V2Payload | undefined,
): { url: string; description: string | undefined }[][] =>
  flattenV2(payload?.components)
    .filter((component) => component.type === ComponentType.MediaGallery)
    .map((gallery) =>
      (gallery.items as { media: { url: string }; description?: string }[]).map((item) => ({
        url: item.media.url,
        description: item.description,
      })),
    );
