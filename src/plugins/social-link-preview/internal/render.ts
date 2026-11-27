/** Reply adapter for the shared Discord preview renderer. */
import type { Message } from 'discord.js';
import type { Translator } from '../../../core/i18n';
import type { RenderablePreviewResult } from '../../../infra/link-preview';
import { renderPreviewTo, type PreviewRenderOptions } from '../../../infra/discord/social-preview';

export { buildCardEmbed } from '../../../infra/discord/social-preview';

/** Keep images, GIF animations and source links while withholding downloadable video variants. */
const withoutDownloads = (result: RenderablePreviewResult): RenderablePreviewResult => {
  if (result.kind === 'card') {
    return { kind: 'card', card: result.card, sourceUrl: result.sourceUrl };
  }
  if (result.kind === 'post') {
    const media = result.post.media.map((item) =>
      item.kind === 'photo' ? item : { ...item, variants: [] },
    );
    return { ...result, post: { ...result.post, media } };
  }
  return result;
};

interface ReplyRenderOptions extends PreviewRenderOptions {
  readonly videoEnabled?: boolean;
  /** Receives each reply the preview posts; a preview may take several. */
  readonly onReply?: (reply: Message) => void;
}

export const renderPreview = (
  message: Message,
  result: RenderablePreviewResult,
  translator: Translator,
  options: ReplyRenderOptions = {},
): Promise<void> =>
  renderPreviewTo(
    async (payload) => {
      const reply = await message.reply(payload);
      options.onReply?.(reply);
      return reply;
    },
    options.videoEnabled === false ? withoutDownloads(result) : result,
    translator,
    options,
  );
