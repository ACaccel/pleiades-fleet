/**
 * Components V2 views of the `event`-channel mirror: one container per event
 * with the actor's name and avatar beside the title, the event body below it
 * and a Discord timestamp as subtext.
 *
 * Member content is shown raw, as moderators need to see what was written, but
 * each block sits in its own text display so unbalanced markdown cannot reach
 * the rest of the card. Mentions render without pinging: every payload carries
 * `allowedMentions: { parse: [] }`. Text is budgeted to stay under the
 * 4000-character message limit, degrading with an "N more" line.
 */
import {
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  escapeMarkdown,
  type MessageCreateOptions,
} from 'discord.js';

import type { Translator } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';

const K = 'replies:guild_events';

/** A gallery holds at most ten items, and a message carries at most ten attachments. */
const MAX_GALLERY_ITEMS = 10;
/** Quoted message text, per block; two blocks plus the frame stay under 4000. */
const MAX_QUOTED_TEXT = 1600;
/** Role mention lists and the file list, each well inside the message limit. */
const MAX_LIST_TEXT = 1200;
/** Names of the uploaded images under the gallery. */
const MAX_IMAGE_NAMES_TEXT = 600;

export interface EventActor {
  readonly id: string;
  readonly name: string;
  readonly avatarUrl: string;
}

export interface EventAttachment {
  /** The original file name, shown in the card's text. */
  readonly name: string;
  /** Discord CDN link, gone soon after deletion; `undefined` when only the archive knows the file. */
  readonly url: string | undefined;
  readonly contentType: string | null;
  /** Name of the archived copy sent with the card; the card references it as `attachment://<name>`. */
  readonly uploadName?: string;
}

/** A send payload for the event channel. */
export type EventPayload = MessageCreateOptions & {
  readonly components: readonly ContainerBuilder[];
  readonly flags: MessageFlags.IsComponentsV2;
  readonly allowedMentions: { readonly parse: readonly [] };
};

type T = Translator['t'];

const NO_MENTIONS = { parse: [] } as const;

const unix = (at: number): number => Math.floor(at / 1000);

/** Cut to `max` code points, marking the cut. */
const clip = (text: string, max: number): string => {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

/** Block-quote every line, then cut the quoted text to the budget. */
const quote = (text: string): string =>
  clip(
    text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n'),
    MAX_QUOTED_TEXT,
  );

/**
 * Join `items` with `separator` while they fit in `budget` characters; the
 * rest becomes one "N more" note so a long list never breaks the message.
 */
export const joinWithin = (
  items: readonly string[],
  separator: string,
  budget: number,
  more: (count: number) => string,
): string => {
  const kept: string[] = [];
  let used = 0;
  for (const [index, item] of items.entries()) {
    const cost = item.length + (kept.length > 0 ? separator.length : 0);
    if (used + cost > budget) {
      const rest = more(items.length - index);
      return kept.length === 0 ? rest : `${kept.join(separator)}${separator}${rest}`;
    }
    kept.push(item);
    used += cost;
  }
  return kept.join(separator);
};

const text = (content: string): TextDisplayBuilder => new TextDisplayBuilder().setContent(content);

/** Title, actor and context lines, with the actor's avatar beside them. */
const header = (title: string, actor: EventActor, lines: readonly string[], t: T): SectionBuilder =>
  new SectionBuilder()
    .addTextDisplayComponents(
      text(
        [
          `### ${title}`,
          t(`${K}.actor`, { name: escapeMarkdown(actor.name), mention: `<@${actor.id}>` }),
          ...lines,
        ].join('\n'),
      ),
    )
    .setThumbnailAccessory((thumbnail) =>
      thumbnail.setURL(actor.avatarUrl).setDescription(clip(actor.name, 1024)),
    );

const footer = (at: number): TextDisplayBuilder => text(`-# <t:${unix(at)}:f>`);

const payload = (container: ContainerBuilder): EventPayload => ({
  components: [container],
  flags: MessageFlags.IsComponentsV2,
  allowedMentions: NO_MENTIONS,
});

const roleList = (roleIds: readonly string[], t: T): string =>
  roleIds.length === 0
    ? t(`${K}.none`)
    : joinWithin(
        roleIds.map((id) => `<@&${id}>`),
        t(`${K}.list_separator`),
        MAX_LIST_TEXT,
        (count) => t(`${K}.more`, { count }),
      );

export interface RoleUpdateInput {
  readonly member: EventActor;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly at: number;
}

export const roleUpdateView = (input: RoleUpdateInput, t: T): EventPayload =>
  payload(
    new ContainerBuilder()
      .setAccentColor(EMBED_COLORS.info)
      .addSectionComponents(header(t(`${K}.role_update.title`), input.member, [], t))
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        text(`**${t(`${K}.role_update.added`)}**\n${roleList(input.added, t)}`),
        text(`**${t(`${K}.role_update.removed`)}**\n${roleList(input.removed, t)}`),
        footer(input.at),
      ),
  );

export interface MessageUpdateInput {
  readonly author: EventActor;
  readonly channelId: string;
  readonly before: string;
  readonly after: string;
  /** The edited message, which still exists. */
  readonly url: string;
  readonly at: number;
}

export const messageUpdateView = (input: MessageUpdateInput, t: T): EventPayload =>
  payload(
    new ContainerBuilder()
      .setAccentColor(EMBED_COLORS.info)
      .addSectionComponents(
        header(
          t(`${K}.message_update.title`),
          input.author,
          [t(`${K}.channel`, { channel: `<#${input.channelId}>` })],
          t,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        text(`**${t(`${K}.message_update.before`)}**\n${quote(input.before)}`),
        text(`**${t(`${K}.message_update.after`)}**\n${quote(input.after)}`),
      )
      .addActionRowComponents((row) =>
        row.addComponents(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(t(`${K}.message_update.jump`))
            .setURL(input.url),
        ),
      )
      .addTextDisplayComponents(footer(input.at)),
  );

export interface MessageDeleteInput {
  readonly author: EventActor;
  readonly channelId: string;
  readonly content: string;
  readonly attachments: readonly EventAttachment[];
  readonly at: number;
}

const isImage = (attachment: EventAttachment): boolean =>
  attachment.contentType?.startsWith('image/') === true;

/** Where the card loads an image from: the uploaded copy, else the (expiring) CDN link. */
const mediaUrlOf = (attachment: EventAttachment): string | undefined =>
  attachment.uploadName === undefined ? attachment.url : `attachment://${attachment.uploadName}`;

/** One bullet of the file list: a link while the CDN URL is known, the bare name otherwise. */
const fileLine = (file: EventAttachment): string => {
  const name = escapeMarkdown(file.name);
  return file.uploadName === undefined && file.url !== undefined
    ? `- [${name}](${file.url})`
    : `- ${name}`;
};

export const messageDeleteView = (input: MessageDeleteInput, t: T): EventPayload => {
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.neutral)
    .addSectionComponents(
      header(
        t(`${K}.message_delete.title`),
        input.author,
        [t(`${K}.channel`, { channel: `<#${input.channelId}>` })],
        t,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      text(
        `**${t(`${K}.message_delete.content`)}**\n${
          input.content.length > 0 ? quote(input.content) : `-# ${t(`${K}.no_content`)}`
        }`,
      ),
    );

  // Uploaded copies first: they are the ones that still load tomorrow, and the
  // gallery cannot hold more than ten.
  const gallery = input.attachments
    .filter((attachment) => isImage(attachment) && mediaUrlOf(attachment) !== undefined)
    .sort((a, b) => Number(b.uploadName !== undefined) - Number(a.uploadName !== undefined))
    .slice(0, MAX_GALLERY_ITEMS);
  if (gallery.length > 0) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        gallery.map(
          (image) => (item) =>
            item.setURL(mediaUrlOf(image) ?? '').setDescription(clip(image.name, 1024)),
        ),
      ),
    );
    const uploadedImages = gallery.filter((image) => image.uploadName !== undefined);
    if (uploadedImages.length > 0) {
      container.addTextDisplayComponents(
        text(
          `-# ${joinWithin(
            uploadedImages.map((image) => escapeMarkdown(image.name)),
            t(`${K}.list_separator`),
            MAX_IMAGE_NAMES_TEXT,
            (count) => t(`${K}.more`, { count }),
          )}`,
        ),
      );
    }
  }
  const inGallery = new Set(gallery);
  const files = input.attachments.filter((attachment) => !inGallery.has(attachment));
  if (files.length > 0) {
    const list = joinWithin(
      files.map(fileLine),
      '\n',
      MAX_LIST_TEXT,
      (count) => `-# ${t(`${K}.more`, { count })}`,
    );
    container.addTextDisplayComponents(text(`**${t(`${K}.message_delete.files`)}**\n${list}`));
    // A V2 message shows an uploaded file only through a file component.
    const uploadedFiles = files.filter((file) => file.uploadName !== undefined);
    if (uploadedFiles.length > 0) {
      container.addFileComponents(
        uploadedFiles.map(
          (file) => (component) => component.setURL(`attachment://${file.uploadName ?? ''}`),
        ),
      );
    }
  }
  if (input.attachments.some((attachment) => attachment.uploadName === undefined)) {
    container.addTextDisplayComponents(text(`-# ${t(`${K}.message_delete.links_may_expire`)}`));
  }
  return payload(container.addTextDisplayComponents(footer(input.at)));
};
