/**
 * Components V2 views of `/bug_report` tickets: the hub post's starter
 * card, the reporter's DM notices and relayed messages.
 *
 * Every DM to the reporter ends in a ticket marker: a subtext text display
 * with the fixed component ID {@link TICKET_MARKER_ID}. A reporter's reply
 * that quotes the DM is routed by that marker, which survives any
 * rewording of the visible text and never reads the reporter's own words.
 */
import {
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  escapeMarkdown,
} from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  actionButton,
  buttonRow,
  divider,
  joinWithinLimit,
  textBlock,
  V2_MAX_TEXT_LENGTH,
} from '../../infra/discord/v2';
import type { BugTicketType } from '../../persistence/schemas/bug-ticket.schema';
import { encodeId } from '../../infra/discord/custom-id';

/**
 * The component ID of the ticket marker. Discord keeps a component's `id`
 * on the stored message; it only has to be unique within that message.
 */
export const TICKET_MARKER_ID = 9001;

/** Discord shows at most ten items in one media gallery. */
const MAX_GALLERY_ITEMS = 10;
/** Room a long message always leaves for links to its other files. */
const MIN_FILE_LIST_LENGTH = 1000;

export const TICKET_BUTTON = {
  close: encodeId('bug_ticket', 'close'),
  reopen: encodeId('bug_ticket', 'reopen'),
} as const;

const truncate = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;

/** The subtext line naming the ticket, read back by {@link ticketMarkerText}. */
const ticketMarker = (number: number, t: BoundTranslate): TextDisplayBuilder =>
  new TextDisplayBuilder()
    .setId(TICKET_MARKER_ID)
    .setContent(`-# ${t('replies:bug_report.ticket_marker', { number })}`);

/** A component as discord.js exposes it on a fetched message, or a builder. */
interface ComponentSource {
  toJSON(): unknown;
}

interface ComponentJson {
  readonly id?: number;
  readonly content?: string;
  readonly components?: readonly ComponentJson[];
}

/** The ticket marker's text in a message's components, when it has one. */
export const ticketMarkerText = (
  components: readonly ComponentSource[] | undefined,
): string | undefined => {
  const visit = (nodes: readonly ComponentJson[]): string | undefined => {
    for (const node of nodes) {
      if (node.id === TICKET_MARKER_ID && typeof node.content === 'string') return node.content;
      const nested = node.components === undefined ? undefined : visit(node.components);
      if (nested !== undefined) return nested;
    }
    return undefined;
  };
  return visit((components ?? []).map((component) => component.toJSON() as ComponentJson));
};

export interface StarterCardInput {
  readonly number: number;
  readonly type: BugTicketType;
  readonly title: string;
  readonly content: string;
  readonly reporter: {
    readonly id: string;
    readonly displayAvatarURL: () => string;
  };
  readonly source: {
    readonly guildId: string;
    readonly guildName: string;
    readonly channelId: string;
  } | null;
}

/**
 * The hub post's first message: the report, a section with its type,
 * reporter and source beside the reporter's avatar, and the close and
 * reopen buttons. The reporter mention is for reading; the payload allows
 * no mentions.
 */
export const starterCard = (input: StarterCardInput, t: BoundTranslate): ContainerBuilder => {
  const label = (key: string): string => `**${t(`replies:bug_report.${key}`)}**`;
  const facts: [string, string, string] = [
    `${label('field_type')} ${t(`replies:bug_report.type_${input.type}`)}`,
    `${label('field_reporter')} <@${input.reporter.id}> (${input.reporter.id})`,
    `${label('field_source')} ${
      input.source
        ? `${input.source.guildName} (${input.source.guildId}) <#${input.source.channelId}>`
        : t('replies:bug_report.source_dm')
    }`,
  ];
  const heading = `## #${String(input.number)} ${input.title}`;
  const room = V2_MAX_TEXT_LENGTH - heading.length - 1 - facts.join('').length;
  return new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.warning)
    .addTextDisplayComponents(textBlock(heading, truncate(input.content, room)))
    .addSeparatorComponents(divider())
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(...facts.map((fact) => textBlock(fact)))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(input.reporter.displayAvatarURL())),
    )
    .addActionRowComponents(
      buttonRow(
        actionButton(TICKET_BUTTON.close, t('replies:bug_report.button_close'), ButtonStyle.Danger),
        actionButton(TICKET_BUTTON.reopen, t('replies:bug_report.button_reopen')),
      ),
    );
};

/** A DM notice to the reporter: a heading, an optional body and the ticket marker. */
export const dmNotice = (
  input: {
    readonly number: number;
    readonly color: number;
    readonly title: string;
    readonly body?: string;
  },
  t: BoundTranslate,
): ContainerBuilder =>
  new ContainerBuilder()
    .setAccentColor(input.color)
    .addTextDisplayComponents(
      textBlock(`### ${input.title}`, ...(input.body === undefined ? [] : [input.body])),
      ticketMarker(input.number, t),
    );

/** The parts of a Discord message a relay card shows. */
export interface RelayedMessage {
  readonly content: string;
  readonly attachments: ReadonlyMap<
    string,
    { readonly url: string; readonly name: string; readonly contentType: string | null }
  >;
}

const isImage = (file: { readonly contentType: string | null }): boolean =>
  file.contentType?.startsWith('image/') === true;

/**
 * A relayed message: the author line, the text, images in a media gallery
 * and other files as a link list. With `markerFor`, a DM to the reporter,
 * it ends in that ticket's marker. Text is cut, and surplus images or files
 * become an "N more" line, so the card stays within the V2 limits.
 */
export const relayCard = (
  message: RelayedMessage,
  input: { readonly author: string; readonly color: number; readonly markerFor?: number },
  t: BoundTranslate,
): ContainerBuilder => {
  const files = [...message.attachments.values()];
  const images = files.filter(isImage);
  const shownImages = images.slice(0, MAX_GALLERY_ITEMS);
  const others = [...images.slice(MAX_GALLERY_ITEMS), ...files.filter((file) => !isImage(file))];
  const more = (count: number): string => `-# ${t('replies:bug_report.files_more', { count })}`;
  const marker = input.markerFor === undefined ? undefined : ticketMarker(input.markerFor, t);
  const author = `**${input.author}**`;
  const markerLength = marker?.toJSON().content.length ?? 0;

  // The file list takes what the text leaves, but at least a few links' worth.
  const listRoom = Math.max(
    MIN_FILE_LIST_LENGTH,
    V2_MAX_TEXT_LENGTH - author.length - 1 - message.content.length - markerLength,
  );
  const fileList =
    others.length === 0
      ? ''
      : joinWithinLimit(
          others.map((file) => `- [${escapeMarkdown(file.name)}](${file.url})`),
          { maxLength: listRoom, more },
        );
  const reserved = author.length + 1 + fileList.length + markerLength;
  const card = new ContainerBuilder()
    .setAccentColor(input.color)
    .addTextDisplayComponents(
      textBlock(
        author,
        ...(message.content.length > 0
          ? [truncate(message.content, V2_MAX_TEXT_LENGTH - reserved)]
          : []),
      ),
    );
  if (shownImages.length > 0) {
    card.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        shownImages.map((image) => (item) => item.setURL(image.url)),
      ),
    );
  }
  if (fileList.length > 0) card.addTextDisplayComponents(textBlock(fileList));
  if (marker !== undefined) card.addTextDisplayComponents(marker);
  return card;
};
