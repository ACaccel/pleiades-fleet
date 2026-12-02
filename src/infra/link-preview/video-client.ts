import type { Readable } from 'node:stream';

import { createPublicDispatcher, fetchStream, isUnsafeRedirectHost } from '../http';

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
 * Download only supported video responses. Saturation falls back immediately,
 * so incoming messages cannot build an unbounded download queue.
 */
export const downloadPreviewVideo = async (
  url: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<PreviewVideo | null> => {
  if (
    activeDownloads >= MAX_DOWNLOADS ||
    !Number.isInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > HARD_MAX_BYTES ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 60_000
  )
    return null;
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
    if (name === undefined) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const bytes = chunk as Buffer;
      size += bytes.length;
      chunks.push(bytes);
    }
    return size > 0 ? { data: Buffer.concat(chunks, size), name } : null;
  } catch {
    // Oversize, refused, failed or timed-out downloads all fall back to a link.
    return null;
  } finally {
    if (stream !== undefined) {
      stream.on('error', () => undefined);
      stream.destroy();
    }
    activeDownloads -= 1;
  }
};
