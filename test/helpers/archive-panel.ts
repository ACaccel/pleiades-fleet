/**
 * Inspection helpers for `/archive` panels, which are one Components V2 container.
 */
import { ComponentType, MessageFlags } from 'discord.js';
import { expect } from 'vitest';
import { archivePanelMessage, type ArchivePanel } from '../../src/application/archive/panel';
import {
  expectV2Payload,
  ofType,
  texts,
  topLevel,
  type ComponentJson,
} from '../fixtures/discord/v2-card';

type ButtonJson = ComponentJson & { readonly custom_id?: string; readonly disabled?: boolean };

/** Every button in document order. */
export const panelButtons = (panel: ArchivePanel): ButtonJson[] =>
  ofType(topLevel(panel), ComponentType.Button) as ButtonJson[];

export const panelButtonIds = (panel: ArchivePanel): (string | undefined)[] =>
  panelButtons(panel).map((button) => button.custom_id);

/** All text of the panel, one text display per line group. */
export const panelText = (panel: ArchivePanel): string => texts(topLevel(panel)).join('\n');

/** The heading text display, without its `## ` marker. */
export const panelHeading = (panel: ArchivePanel): string =>
  (texts(topLevel(panel))[0] ?? '').replace(/^## /, '');

export const panelColor = (panel: ArchivePanel): number | undefined =>
  topLevel(panel)[0]?.accent_color;

/** Asserts the panel is one container inside the V2 limits that pings no one. */
export const expectArchivePanel = (panel: ArchivePanel): void => {
  const message = archivePanelMessage(panel);
  expect(message.allowedMentions).toEqual({ parse: [] });
  const components = expectV2Payload(message);
  expect(components.map((component) => component.type)).toEqual([ComponentType.Container]);
};

const MARKED_HEADING = /^## (?:\p{Extended_Pictographic}️? )?/u;

/**
 * Headings, without their status mark, of the V2 cards among sent messages or
 * REST bodies; plain mention lines are skipped.
 */
export const cardHeadings = (messages: readonly unknown[]): string[] =>
  messages
    .filter((message) => (message as { flags?: unknown }).flags === MessageFlags.IsComponentsV2)
    .map((message) =>
      (texts(topLevel(message as Parameters<typeof topLevel>[0]))[0] ?? '').replace(
        MARKED_HEADING,
        '',
      ),
    );

/** All text of one V2 message or REST body. */
export const cardText = (message: unknown): string =>
  texts(topLevel(message as Parameters<typeof topLevel>[0])).join('\n');

/** A V2 card's heading (without its mark) and the rest of its text. */
export const cardSummary = (message: unknown): { title: string; description: string } => {
  const [heading = '', ...rest] = texts(topLevel(message as Parameters<typeof topLevel>[0]));
  return { title: heading.replace(MARKED_HEADING, ''), description: rest.join('\n') };
};

/** The route and card heading of the last REST message edit. */
export const lastCardEdit = (patch: {
  readonly mock: { readonly lastCall?: readonly unknown[] };
}): { route: unknown; title: string } => {
  const [route, options] = patch.mock.lastCall ?? [];
  return { route, title: cardSummary((options as { body: unknown }).body).title };
};
