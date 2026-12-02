/**
 * The sticker/emoji menu reply: one Components V2 container listing each item
 * with a link to its original file, and every previewable item in one gallery.
 * Lottie stickers are JSON animations a gallery cannot show, so they appear
 * only as a line with a note.
 */
import {
  ContainerBuilder,
  MediaGalleryBuilder,
  MessageFlags,
  TextDisplayBuilder,
  escapeMarkdown,
  type InteractionEditReplyOptions,
} from 'discord.js';

import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';

import { MAX_ITEMS, type MediaItem } from './collect-media';

type T = (key: string, params?: Record<string, string | number>) => string;

/** Escapes the name so `_`, `*` and `~` in it stay literal. */
const itemLine = (item: MediaItem, t: T): string => {
  const line = `**${t(`${item.kind}_title`, { name: escapeMarkdown(item.name) })}** · [${t('open')}](${item.url})`;
  return item.previewable ? line : `${line}\n-# ${t('lottie_note')}`;
};

/** `t` resolves keys under `replies:menu_get_sticker`. */
export const mediaReply = (
  items: readonly MediaItem[],
  t: T,
): InteractionEditReplyOptions & { flags: MessageFlags.IsComponentsV2 } => {
  const shown = items.slice(0, MAX_ITEMS);
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(shown.map((item) => itemLine(item, t)).join('\n')),
    );
  const previews = shown.filter((item) => item.previewable);
  if (previews.length > 0) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        previews.map((item) => (gallery) => gallery.setURL(item.url).setDescription(item.name)),
      ),
    );
  }
  if (items.length > MAX_ITEMS) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${t('more_omitted', { count: MAX_ITEMS })}`),
    );
  }
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
};
