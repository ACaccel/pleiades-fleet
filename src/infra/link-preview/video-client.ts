import type { Readable } from 'node:stream';

import { HttpError, createPublicDispatcher, fetchStream, isUnsafeRedirectHost } from '../http';

export interface PreviewVideo {
  readonly data: Buffer;
  readonly name: string;
}

/** Refuses internal addresses on the initial host and every redirect hop. */
const dispatcher = createPublicDispatcher();
const MAX_DOWNLOADS = 2;
const MAX_REDIRECTS = 5;
const HARD_MAX_BYTES = 25 * 1024 * 1024;
let activeDownloads = 0;

/** Credential-free HTTPS on the default port to a public literal host. */
const assertVideoUrl = (url: URL): void => {
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    (url.port !== '' && url.port !== '443') ||
    isUnsafeRedirectHost(url.hostname)
  )
    throw new Error('Unsafe video URL');
};

/** File name for a supported video media type; `undefined` for anything else. */
const videoName = (contentType: string | null): string | undefined => {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  if (type === 'video/mp4') return 'facebook.mp4';
  if (type === 'video/quicktime') return 'facebook.mov';
  return undefined;
};

/**
 * Why a download yielded no video: `busy` (every download slot taken),
 * `invalid-limits`, `unsupported-type`, `empty`, `invalid-url`, or the
 * {@link HttpError} code of the failed request (`ETIMEDOUT`,
 * `ERR_BODY_TOO_LARGE`, `ERR_HTTP_STATUS`, ...).
 */
export type VideoDownloadFailure = string;

/**
 * Download only supported video responses. Saturation falls back immediately,
 * so incoming messages cannot build an unbounded download queue. Every `null`
 * is reported to `onFailure` first, so the caller can log why a card fell
 * back to a link.
 */
export const downloadPreviewVideo = async (
  url: string,
  maxBytes: number,
  timeoutMs: number,
  onFailure?: (reason: VideoDownloadFailure) => void,
): Promise<PreviewVideo | null> => {
  if (activeDownloads >= MAX_DOWNLOADS) {
    onFailure?.('busy');
    return null;
  }
  if (
    !Number.isInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > HARD_MAX_BYTES ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 60_000
  ) {
    onFailure?.('invalid-limits');
    return null;
  }
  let stream: Readable | undefined;
  activeDownloads += 1;
  try {
    assertVideoUrl(new URL(url));
    const response = await fetchStream(url, {
      timeoutMs,
      dispatcher,
      maxRedirects: MAX_REDIRECTS,
      maxBytes,
      onRedirect: assertVideoUrl,
      headers: { Accept: 'video/mp4, video/quicktime', 'User-Agent': 'Discordbot/2.0' },
    });
    stream = response.body;
    const name = videoName(response.headers.get('content-type'));
    if (name === undefined) {
      onFailure?.('unsupported-type');
      return null;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const bytes = chunk as Buffer;
      size += bytes.length;
      chunks.push(bytes);
    }
    if (size === 0) {
      onFailure?.('empty');
      return null;
    }
    return { data: Buffer.concat(chunks, size), name };
  } catch (error) {
    // Oversize, refused, failed or timed-out downloads all fall back to a link.
    onFailure?.(error instanceof HttpError ? error.code : 'invalid-url');
    return null;
  } finally {
    if (stream !== undefined) {
      stream.on('error', () => undefined);
      stream.destroy();
    }
    activeDownloads -= 1;
  }
};
