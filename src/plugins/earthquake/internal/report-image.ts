/**
 * Downloads a CWA report's map image so the bot uploads it with the card.
 *
 * Discord shows a remote gallery image through its own media proxy, and the
 * proxy cannot load the CWA's image host, so a card that only links the image
 * renders a broken picture. An uploaded copy is served by Discord itself.
 *
 * The URL is upstream data, so only HTTPS on the CWA's own domain is fetched,
 * without redirects, under a deadline and a byte cap, and the bytes must
 * start with an image signature. Any failure yields `undefined`: the report
 * is posted without its picture rather than held back.
 */
import { fetchBuffer } from '../../../infra/http';
import { sniffImageType, type DownloadedImageType } from '../../../infra/discord/image-download';

/** Domain the CWA serves its report images from, with any subdomain. */
const CWA_DOMAIN = 'cwa.gov.tw';
/** Report maps are about half a megabyte; the cap stays under Discord's upload limit. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10_000;

const EXTENSION_BY_TYPE: Readonly<Record<DownloadedImageType, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/** A downloaded report image, ready to attach to the card's message. */
export interface ReportImage {
  /** File name the card references as `attachment://<name>`. */
  readonly name: string;
  readonly bytes: Buffer;
}

/** Why a report image was not downloaded. */
type ReportImageFailure = 'untrusted_url' | 'download_failed' | 'not_an_image';

export type ReportImageResult =
  | { readonly ok: true; readonly image: ReportImage }
  | { readonly ok: false; readonly reason: ReportImageFailure; readonly cause?: unknown };

/** Fetches at most `maxBytes` of `url`; replaced in tests. */
export type FetchImageBytes = (url: string, maxBytes: number) => Promise<Buffer>;

const fetchCwaImage: FetchImageBytes = async (url, maxBytes) =>
  (await fetchBuffer(url, { timeoutMs: DOWNLOAD_TIMEOUT_MS, maxBytes, maxRedirects: 0 })).body;

const isCwaImageUrl = (url: string): boolean => {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === 'https:' && (hostname === CWA_DOMAIN || hostname.endsWith(`.${CWA_DOMAIN}`))
    );
  } catch {
    return false;
  }
};

/** Download and verify one report image. Never throws. */
export const downloadReportImage = async (
  url: string,
  fetchBytes: FetchImageBytes = fetchCwaImage,
): Promise<ReportImageResult> => {
  if (!isCwaImageUrl(url)) return { ok: false, reason: 'untrusted_url' };
  let bytes: Buffer;
  try {
    bytes = await fetchBytes(url, MAX_IMAGE_BYTES);
  } catch (cause: unknown) {
    return { ok: false, reason: 'download_failed', cause };
  }
  const type = bytes.length > MAX_IMAGE_BYTES ? undefined : sniffImageType(bytes);
  if (type === undefined) return { ok: false, reason: 'not_an_image' };
  return { ok: true, image: { name: `earthquake-report.${EXTENSION_BY_TYPE[type]}`, bytes } };
};
