/**
 * The Components V2 announcement members see, shared by the private
 * preview and the published message so both look the same.
 */
import {
  ContainerBuilder,
  MediaGalleryBuilder,
  MessageFlags,
  TextDisplayBuilder,
  type APIMessageTopLevelComponent,
  type JSONEncodable,
  type MessageMentionOptions,
} from 'discord.js';
import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import type { AnnouncementAccent } from '../../persistence/repositories/announcement.repo';

/** Discord's cap on the text across all text displays of one message. */
export const MESSAGE_TEXT_LIMIT = 4000;
/** Discord's cap on components, nested ones included, in one message. */
export const MESSAGE_COMPONENT_LIMIT = 40;

const ACCENT_COLORS: Readonly<Record<AnnouncementAccent, number>> = EMBED_COLORS;

export interface AnnouncementView {
  readonly title: string | null;
  readonly body: string;
  readonly roleId: string | null;
  readonly accent: AnnouncementAccent;
  readonly showAuthor: boolean;
  readonly authorId: string;
  /** `attachment://<name>` when uploading the stored bytes, a CDN URL for the preview. */
  readonly imageUrl: string | null;
}

export type TopLevelComponent = JSONEncodable<APIMessageTopLevelComponent>;

export interface AnnouncementMessage {
  readonly flags: MessageFlags.IsComponentsV2;
  readonly components: TopLevelComponent[];
  readonly allowedMentions: MessageMentionOptions;
}

/** Only the chosen role may be pinged; text in the body never mentions anyone. */
export const announcementMentions = (roleId: string | null): MessageMentionOptions =>
  roleId === null ? { parse: [] } : { parse: [], roles: [roleId] };

/** One line, as Discord headings cannot span lines. */
export const normalizeTitle = (title: string | null): string | null => {
  const text = (title ?? '').replace(/\s+/g, ' ').trim();
  return text === '' ? null : text;
};

/** The announcement card: heading and body, optional image and author footer. */
export const buildAnnouncementContainer = (
  view: AnnouncementView,
  t: BoundTranslate,
): ContainerBuilder => {
  const title = normalizeTitle(view.title);
  const container = new ContainerBuilder()
    .setAccentColor(ACCENT_COLORS[view.accent])
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(title === null ? view.body : `## ${title}\n${view.body}`),
    );
  if (view.imageUrl !== null)
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems({ media: { url: view.imageUrl } }),
    );
  if (view.showAuthor)
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ${t('replies:announce.footer', { user: `<@${view.authorId}>` })}`,
      ),
    );
  return container;
};

/** The role mention as its own text above the card, so it notifies the role. */
export const roleMentionDisplay = (roleId: string | null): TextDisplayBuilder[] =>
  roleId === null ? [] : [new TextDisplayBuilder().setContent(`<@&${roleId}>`)];

/** The public message, with mentions limited to the chosen role. */
export const buildAnnouncementMessage = (
  view: AnnouncementView,
  t: BoundTranslate,
): AnnouncementMessage => ({
  flags: MessageFlags.IsComponentsV2,
  components: [...roleMentionDisplay(view.roleId), buildAnnouncementContainer(view, t)],
  allowedMentions: announcementMentions(view.roleId),
});

interface ComponentJson {
  readonly type?: number;
  readonly content?: unknown;
  readonly components?: readonly ComponentJson[];
  readonly accessory?: ComponentJson;
}

const TEXT_DISPLAY = 10;

const walk = (
  components: readonly TopLevelComponent[],
  visit: (component: ComponentJson) => void,
): void => {
  const step = (component: ComponentJson): void => {
    visit(component);
    component.components?.forEach(step);
    if (component.accessory) step(component.accessory);
  };
  for (const component of components) step(component.toJSON() as ComponentJson);
};

/** Characters across every text display, the quantity Discord limits to 4000. */
export const textLengthOf = (components: readonly TopLevelComponent[]): number => {
  let total = 0;
  walk(components, (component) => {
    if (component.type === TEXT_DISPLAY && typeof component.content === 'string')
      total += component.content.length;
  });
  return total;
};

/** Every component, nested ones included, the quantity Discord limits to 40. */
export const componentCountOf = (components: readonly TopLevelComponent[]): number => {
  let total = 0;
  walk(components, () => {
    total += 1;
  });
  return total;
};

/** Whether a message fits Discord's Components V2 text and component limits. */
export const fitsMessageLimits = (components: readonly TopLevelComponent[]): boolean =>
  textLengthOf(components) <= MESSAGE_TEXT_LIMIT &&
  componentCountOf(components) <= MESSAGE_COMPONENT_LIMIT;
