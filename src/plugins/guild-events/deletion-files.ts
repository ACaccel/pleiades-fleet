/**
 * Choosing which archived copies of a deleted message's attachments travel
 * with its log card.
 *
 * Discord removes a deleted message's CDN objects almost at once, so the card
 * uploads the bot's own archived copies and points its gallery and file
 * components at them with `attachment://` references. Everything that does not
 * fit Discord's upload limits (or could not be read back) stays a plain link,
 * exactly as the card behaved before, and the card says such links may stop
 * working. If Discord rejects the upload (an HTTP 413, or the bot lacking
 * Attach Files in the event channel) the card is sent once more without files.
 * Archiving itself never depends on this card: files are archived regardless
 * of the channel's rank, and a rank-suppressed channel posts nothing.
 */
import { AttachmentBuilder, GuildPremiumTier } from 'discord.js';

import type { ArchivedFile } from '../../infra/discord';

import type { EventAttachment } from './views';

const MIB = 1024 * 1024;

/** A message carries at most ten attachments. */
export const MAX_UPLOAD_FILES = 10;

/** Per-message total for a guild without a boost perk; boosted tiers raise the per-file size instead. */
const BASE_TOTAL_BYTES = 25 * MIB;

/** Longest stem and extension kept in an `attachment://` name. */
const MAX_STEM_LENGTH = 48;
const MAX_EXTENSION_LENGTH = 10;

export interface UploadLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

/**
 * Upload limits for a guild, from its boost tier. discord.js exposes no
 * upload-limit property, so the documented tier sizes are mirrored here; an
 * unknown tier (partial guild data) gets the base limit, which is always safe.
 */
export const uploadLimitsFor = (tier: GuildPremiumTier | undefined): UploadLimits => {
  const maxFileBytes =
    tier === GuildPremiumTier.Tier3
      ? 100 * MIB
      : tier === GuildPremiumTier.Tier2
        ? 50 * MIB
        : 10 * MIB;
  return {
    maxFiles: MAX_UPLOAD_FILES,
    maxFileBytes,
    maxTotalBytes: Math.max(BASE_TOTAL_BYTES, maxFileBytes),
  };
};

const asciiSafe = (text: string): string =>
  text.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * ASCII-only, collision-free name for an `attachment://` reference. The
 * 1-based `index` makes it unique within a message even when two files share a
 * name, or when sanitising erases a name entirely (a CJK-only file name). The
 * original name is shown in the card's text and the attachment description.
 */
export const uploadNameFor = (index: number, original: string): string => {
  const dot = original.lastIndexOf('.');
  const stem = asciiSafe(dot > 0 ? original.slice(0, dot) : original).slice(0, MAX_STEM_LENGTH);
  const extension =
    dot > 0 ? asciiSafe(original.slice(dot + 1)).slice(0, MAX_EXTENSION_LENGTH) : '';
  return `${String(index)}_${stem.length > 0 ? stem : 'file'}${extension.length > 0 ? `.${extension}` : ''}`;
};

interface PlannedUpload {
  readonly file: ArchivedFile;
  readonly uploadName: string;
}

/**
 * Greedy selection in the given order: a file over the per-file limit, or one
 * that would push the message past the file-count or total-size limit, is
 * skipped and later (smaller) files still get their chance.
 */
export const planUploads = (
  files: readonly ArchivedFile[],
  limits: UploadLimits,
): readonly PlannedUpload[] => {
  const planned: PlannedUpload[] = [];
  let total = 0;
  for (const file of files) {
    if (planned.length >= limits.maxFiles) break;
    if (file.size > limits.maxFileBytes || total + file.size > limits.maxTotalBytes) continue;
    total += file.size;
    planned.push({ file, uploadName: uploadNameFor(planned.length + 1, file.name) });
  }
  return planned;
};

/** Image types a media gallery can display, for archived files the message no longer describes. */
const IMAGE_TYPES_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

const guessContentType = (name: string): string | null => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? null : (IMAGE_TYPES_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null);
};

/** What the view needs to know about each message attachment. */
interface MessageAttachmentInfo {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly contentType: string | null;
}

export interface DeletionFiles {
  /** The card's attachments: uploaded ones carry `uploadName`, the rest keep their CDN link. */
  readonly attachments: readonly EventAttachment[];
  /** The files to send with the card. */
  readonly files: readonly AttachmentBuilder[];
}

/**
 * Combine a deleted message's own attachment list with the archived copies.
 *
 * Archived copies are matched to attachments by id. A copy the message no
 * longer lists (a partial message whose fetch failed) is still uploaded when
 * it fits, and listed by name when it does not. A copy that cannot be read
 * back is treated like one that does not fit.
 */
export const prepareDeletionFiles = async (
  messageAttachments: readonly MessageAttachmentInfo[],
  archived: readonly ArchivedFile[],
  limits: UploadLimits,
): Promise<DeletionFiles> => {
  const position = new Map(messageAttachments.map((attachment, index) => [attachment.id, index]));
  const ordered = [...archived].sort(
    (a, b) =>
      (position.get(a.attachmentId ?? '') ?? Number.MAX_SAFE_INTEGER) -
      (position.get(b.attachmentId ?? '') ?? Number.MAX_SAFE_INTEGER),
  );

  const uploaded = new Map<ArchivedFile, { uploadName: string; builder: AttachmentBuilder }>();
  const planned = planUploads(ordered, limits);
  const loaded = await Promise.allSettled(planned.map(async ({ file }) => file.read()));
  for (const [index, result] of loaded.entries()) {
    const plan = planned[index];
    if (plan === undefined || result.status !== 'fulfilled') continue;
    uploaded.set(plan.file, {
      uploadName: plan.uploadName,
      builder: new AttachmentBuilder(result.value, {
        name: plan.uploadName,
        description: plan.file.name.slice(0, 1024),
      }),
    });
  }

  const archivedById = new Map(
    ordered.flatMap((file) => (file.attachmentId === undefined ? [] : [[file.attachmentId, file]])),
  );
  const attachments: EventAttachment[] = messageAttachments.map((attachment) => {
    const copy = archivedById.get(attachment.id);
    const upload = copy === undefined ? undefined : uploaded.get(copy);
    return {
      name: attachment.name,
      url: attachment.url,
      contentType: attachment.contentType,
      ...(upload === undefined ? {} : { uploadName: upload.uploadName }),
    };
  });
  const listed = new Set(messageAttachments.map((attachment) => attachment.id));
  for (const file of ordered) {
    if (file.attachmentId !== undefined && listed.has(file.attachmentId)) continue;
    const upload = uploaded.get(file);
    attachments.push({
      name: file.name,
      url: undefined,
      contentType: guessContentType(file.name),
      ...(upload === undefined ? {} : { uploadName: upload.uploadName }),
    });
  }

  return { attachments, files: [...uploaded.values()].map((upload) => upload.builder) };
};
