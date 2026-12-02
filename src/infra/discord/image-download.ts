/**
 * Download an image a member uploaded to Discord so the bot can upload it
 * again later. Attachment CDN URLs carry expiring signatures, so a post
 * published hours or days later cannot reference the original URL.
 *
 * Only HTTPS URLs on Discord's CDN hosts are fetched, without redirects,
 * under a deadline and a byte cap; the bytes must start with a PNG, JPEG,
 * GIF or WebP signature whatever content type the upload claimed. The
 * Canvas image loader downloads emoji, sticker and avatar pictures through
 * the same {@link fetchCdnBytes}.
 */
import { HttpError, fetchBuffer } from '../http';

export type DownloadedImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export type ImageDownloadResult =
  | { readonly ok: true; readonly bytes: Buffer; readonly contentType: DownloadedImageType }
  | { readonly ok: false; readonly reason: 'too_large' | 'unsupported' | 'failed' };

/** Content types the upload may declare before any download is attempted. */
export const SUPPORTED_IMAGE_TYPES: readonly DownloadedImageType[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

/** Hosts Discord serves attachments, emoji, stickers and avatars from. */
export const DISCORD_CDN_HOSTS: readonly string[] = ['cdn.discordapp.com', 'media.discordapp.net'];
const DOWNLOAD_TIMEOUT_MS = 15_000;

/** The image type the leading bytes identify, or `undefined` for anything else. */
export const sniffImageType = (bytes: Buffer): DownloadedImageType | undefined => {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  const head = bytes.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return undefined;
};

/** Whether `url` is HTTPS on one of `hosts` (default: Discord's CDN). */
export const isDiscordCdnUrl = (
  url: string,
  hosts: readonly string[] = DISCORD_CDN_HOSTS,
): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && hosts.includes(parsed.hostname);
  } catch {
    return false;
  }
};

const isTooLarge = (error: unknown): boolean =>
  error instanceof HttpError && error.code === 'ERR_BODY_TOO_LARGE';

/**
 * Download a CDN object of at most `maxBytes` under one `timeoutMs` deadline,
 * following no redirects: a CDN URL that redirects is not one to trust.
 */
export const fetchCdnBytes = async (
  url: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<Buffer> => (await fetchBuffer(url, { timeoutMs, maxBytes, maxRedirects: 0 })).body;

type FetchBytes = (url: string, maxBytes: number) => Promise<Buffer>;

const fetchUpload: FetchBytes = (url, maxBytes) =>
  fetchCdnBytes(url, maxBytes, DOWNLOAD_TIMEOUT_MS);

/** Download and verify one Discord-hosted image of at most `maxBytes`. */
export const downloadDiscordImage = async (
  url: string,
  maxBytes: number,
  fetchBytes: FetchBytes = fetchUpload,
): Promise<ImageDownloadResult> => {
  if (!isDiscordCdnUrl(url)) return { ok: false, reason: 'unsupported' };
  let bytes: Buffer;
  try {
    bytes = await fetchBytes(url, maxBytes);
  } catch (error: unknown) {
    return { ok: false, reason: isTooLarge(error) ? 'too_large' : 'failed' };
  }
  if (bytes.length > maxBytes) return { ok: false, reason: 'too_large' };
  const contentType = sniffImageType(bytes);
  return contentType ? { ok: true, bytes, contentType } : { ok: false, reason: 'unsupported' };
};
