import type { Attachment } from 'discord.js';
import { SUPPORTED_IMAGE_TYPES, isDiscordCdnUrl } from '../../infra/discord/image-download';
import { ANNOUNCEMENT_IMAGE_MAX_BYTES } from '../../persistence/schemas/announcement.schema';
import { AnnounceNotice, type DraftImage } from './session';

/**
 * Refuse an unsuitable upload before the form opens, from what Discord
 * reports about it; the bytes themselves are checked when publishing.
 */
export const validateUpload = (
  attachment: Pick<Attachment, 'url' | 'name' | 'contentType' | 'size'> | null,
): DraftImage | null => {
  if (attachment === null) return null;
  const contentType = (attachment.contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    !SUPPORTED_IMAGE_TYPES.some((type) => type === contentType) ||
    !isDiscordCdnUrl(attachment.url)
  )
    throw new AnnounceNotice('replies:announce.problem.image_unsupported');
  if (attachment.size > ANNOUNCEMENT_IMAGE_MAX_BYTES)
    throw new AnnounceNotice('replies:announce.problem.image_too_large', {
      megabytes: ANNOUNCEMENT_IMAGE_MAX_BYTES / (1024 * 1024),
    });
  return {
    url: attachment.url,
    name: attachment.name,
    contentType,
    size: attachment.size,
  };
};
