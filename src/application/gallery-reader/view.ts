/**
 * The gallery reader message: one Components V2 container holding the
 * current page's image, the gallery's title, tags and position, and a row
 * of paging buttons. The page is either a URL staged ahead of time or an
 * attachment uploaded with the message. The first page also lists the
 * gallery's tags, page count and favourites; later pages keep only the
 * title and position so the image stays the focus.
 */
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
} from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  joinWithinLimit,
  textBlock,
  v2Edit,
  v2Message,
} from '../../infra/discord/v2';
import type { Gallery, GallerySourceName } from '../../infra/link-preview';
import {
  encodeGalleryJumpButtonId,
  encodeGalleryJumpModalId,
  encodeGalleryPageButtonId,
  GALLERY_JUMP_INPUT_ID,
} from './custom-id';
import { galleryPageFileName, type GalleryPageMedia } from './service';

const SITE_LABELS: Readonly<Record<GallerySourceName, string>> = {
  nhentai: 'nhentai',
  wnacg: 'wnacg',
  ehentai: 'E-Hentai',
};
const MAX_TITLE = 256;
const MAX_DESCRIPTION = 512;
const MAX_TAG_LINE = 1024;
/** Characters kept for the tag lines after the title, description, footer and counts. */
const TAG_TEXT_ROOM = V2_MAX_TEXT_LENGTH - MAX_TITLE * 2 - MAX_DESCRIPTION - 600;

/** The reader as a new message. */
export type GalleryMessage = ReturnType<typeof v2Message> & {
  readonly files: AttachmentBuilder[];
};

/** The reader as an edit; `attachments: []` replaces the previous page's upload. */
export type GalleryEdit = ReturnType<typeof v2Edit> & {
  readonly files: AttachmentBuilder[];
  readonly attachments: [];
};

const truncate = (text: string, max: number): string => {
  const characters = Array.from(text);
  return characters.length <= max ? text : `${characters.slice(0, max - 3).join('')}...`;
};

/**
 * Text that may sit inside a markdown link label or a bold name without being parsed.
 * Square brackets become their fullwidth forms: Discord's mobile clients print the
 * backslash of an escaped bracket inside a link label.
 */
const plain = (text: string): string =>
  escapeMarkdown(text).replace(/[[\]]/g, (bracket) => (bracket === '[' ? '\uFF3B' : '\uFF3D'));

const button = (customId: string, emoji: string, disabled: boolean): ButtonBuilder =>
  new ButtonBuilder()
    .setCustomId(customId)
    .setStyle(ButtonStyle.Secondary)
    .setEmoji(emoji)
    .setDisabled(disabled);

const pagingRow = (gallery: Gallery, page: number): ActionRowBuilder<ButtonBuilder> => {
  const total = gallery.pages.length;
  const atStart = page <= 1;
  const atEnd = page >= total;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    button(encodeGalleryPageButtonId(gallery, 1, 'f'), '⏮️', atStart),
    button(encodeGalleryPageButtonId(gallery, Math.max(page - 1, 1), 'p'), '◀️', atStart),
    new ButtonBuilder()
      .setCustomId(encodeGalleryJumpButtonId(gallery, total))
      .setStyle(ButtonStyle.Primary)
      .setLabel(`${page} / ${total}`)
      .setDisabled(total <= 1),
    button(encodeGalleryPageButtonId(gallery, Math.min(page + 1, total), 'n'), '▶️', atEnd),
    button(encodeGalleryPageButtonId(gallery, total, 'l'), '⏭️', atEnd),
  );
};

const galleryParts = (
  gallery: Gallery,
  page: number,
  media: GalleryPageMedia,
  t: BoundTranslate,
): { readonly container: ContainerBuilder; readonly files: AttachmentBuilder[] } => {
  const upload =
    media.kind === 'file'
      ? new AttachmentBuilder(media.image.data, {
          name: galleryPageFileName(gallery, page, media.image),
        })
      : undefined;
  // The smallest heading: gallery titles run long and a larger one wraps over many lines on mobile.
  const title = `### [${plain(truncate(gallery.title, MAX_TITLE))}](${gallery.url})`;
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        title,
        ...(page === 1 && gallery.subtitle !== undefined
          ? [plain(truncate(gallery.subtitle, MAX_DESCRIPTION))]
          : []),
      ),
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL(media.kind === 'url' ? media.url : `attachment://${upload?.name ?? ''}`)
          .setDescription(truncate(gallery.title, MAX_TITLE)),
      ),
    );
  if (page === 1) {
    const tagLines = gallery.tags.map(
      (group) =>
        `**${t(`replies:gallery_preview.tag_types.${group.type}`)}**: ${plain(truncate(group.names.join(', '), MAX_TAG_LINE))}`,
    );
    const counts = [
      `**${t('replies:gallery_preview.pages')}**: ${String(gallery.pages.length)}`,
      ...(gallery.favorites === undefined
        ? []
        : [`**${t('replies:gallery_preview.favorites')}**: ${String(gallery.favorites)}`]),
    ].join(' · ');
    container.addTextDisplayComponents(
      textBlock(
        joinWithinLimit(tagLines, {
          maxLength: TAG_TEXT_ROOM,
          more: (count) => t('replies:gallery_preview.more_tags', { count }),
        }),
        counts,
      ),
    );
  }
  container
    .addTextDisplayComponents(
      textBlock(
        `-# ${t('replies:gallery_preview.footer', {
          site: SITE_LABELS[gallery.source],
          id: gallery.id,
          page,
          total: gallery.pages.length,
        })}`,
      ),
    )
    .addActionRowComponents(pagingRow(gallery, page));
  return { container, files: upload === undefined ? [] : [upload] };
};

/** A new reader message; mentions in titles and tags never notify. */
export const buildGalleryMessage = (
  gallery: Gallery,
  page: number,
  media: GalleryPageMedia,
  t: BoundTranslate,
): GalleryMessage => {
  const { container, files } = galleryParts(gallery, page, media, t);
  return { ...v2Message([container]), files };
};

/**
 * The reader as an edit of the message a button or form came from. It
 * clears `content` and `embeds`, so a reader still posted as an embed
 * converts on its first page turn.
 */
export const buildGalleryEdit = (
  gallery: Gallery,
  page: number,
  media: GalleryPageMedia,
  t: BoundTranslate,
): GalleryEdit => {
  const { container, files } = galleryParts(gallery, page, media, t);
  return { ...v2Edit([container]), files, attachments: [] };
};

/** The jump form, opened from the page-position button. */
export const buildGalleryJumpModal = (
  target: Pick<Gallery, 'source' | 'id'>,
  total: number,
  t: BoundTranslate,
): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(encodeGalleryJumpModalId(target))
    .setTitle(t('replies:gallery_preview.jump_title'))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(t('replies:gallery_preview.jump_label', { total }))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(GALLERY_JUMP_INPUT_ID)
            .setStyle(TextInputStyle.Short)
            .setMinLength(1)
            .setMaxLength(4)
            .setRequired(true),
        ),
    );
