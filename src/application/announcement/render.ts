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

/** The card never pings: its role mention, if any, lives in the plain-text line before it. */
const CARD_MENTIONS: MessageMentionOptions = { parse: [] };

/** Longest summary a fallback line takes from the body. */
export const LINE_SUMMARY_MAX = 100;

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

/** The title, or else the body's first non-empty line cut to {@link LINE_SUMMARY_MAX}. */
export const lineSummaryOf = (view: Pick<AnnouncementView, 'title' | 'body'>): string => {
  const title = normalizeTitle(view.title);
  if (title !== null) return title;
  const first = view.body.split('\n').find((line) => line.trim() !== '') ?? '';
  const text = first.replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length <= LINE_SUMMARY_MAX
    ? text
    : `${chars
        .slice(0, LINE_SUMMARY_MAX - 1)
        .join('')
        .trimEnd()}…`;
};

/** A plain-text message: its content and the mentions it may notify. */
export interface AnnouncementLine {
  readonly content: string;
  readonly allowedMentions: MessageMentionOptions;
}

/**
 * The plain-text line sent before the card, or `null` when the post has no
 * role: the role mention and one sentence. Mobile push notifications show a message's `content` but no
 * Components V2 text, so this is the message that pings and that the push shows.
 */
export const buildAnnouncementLine = (
  view: Pick<AnnouncementView, 'title' | 'body' | 'roleId'>,
  t: BoundTranslate,
): AnnouncementLine | null =>
  view.roleId === null
    ? null
    : {
        content: `<@&${view.roleId}> ${t('replies:announce.ping_line', { title: lineSummaryOf(view) })}`,
        allowedMentions: announcementMentions(view.roleId),
      };

/**
 * The public card. It never pings. `legacyRoleMention` keeps the role mention
 * text above the card of a post published before the separate line existed,
 * so editing it does not silently drop what members saw.
 */
export const buildAnnouncementMessage = (
  view: AnnouncementView,
  t: BoundTranslate,
  options: { readonly legacyRoleMention?: boolean } = {},
): AnnouncementMessage => {
  const legacy = options.legacyRoleMention === true && view.roleId !== null;
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [
      ...(legacy ? [new TextDisplayBuilder().setContent(`<@&${view.roleId}>`)] : []),
      buildAnnouncementContainer(view, t),
    ],
    allowedMentions: legacy ? announcementMentions(view.roleId) : CARD_MENTIONS,
  };
};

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
