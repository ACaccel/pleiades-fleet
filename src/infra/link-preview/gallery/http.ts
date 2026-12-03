/**
 * Bounded HTTP access for gallery sources: metadata reads from a source's
 * fixed host and page-image downloads from whatever CDN host the metadata
 * names.
 *
 * Image hosts come from upstream HTML or JSON, so they are untrusted: every
 * request is HTTPS without credentials, on the default port except for the
 * named hosts below, every redirect hop is rechecked, and the socket
 * resolves names through a lookup that refuses private, loopback and
 * link-local addresses, which also closes the DNS-rebinding gap a hostname
 * check alone leaves. Each request has an overall deadline and a body cap.
 */
import { err, ok, type Result } from '../../../core/result';
import {
  HttpError,
  createPublicDispatcher,
  fetchBuffer,
  fetchJson,
  fetchText,
  isUnsafeRedirectHost,
  type HttpRequestOptions,
} from '../../http';
import { translateLinkPreviewError } from '../error-translator';
import type { LinkPreviewFailure } from '../types';

/** Identifies the bot to upstreams rather than impersonating a browser. */
const USER_AGENT = 'Pleiades-link-preview/1.0 (+https://github.com/ACaccel/pleiades-fleet)';
const MAX_REDIRECTS = 3;
/** Ceiling on a metadata body; a long wnacg index page is well under this. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** Image types Discord renders inline in an embed, keyed to a file extension. */
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/**
 * Domains whose image servers listen on arbitrary unprivileged ports:
 * E-Hentai's volunteer-run Hentai@Home nodes (`<node>.hath.network:<port>`).
 * Only named hosts under them qualify, never an IP literal, and the
 * resolver still refuses private addresses.
 */
const ANY_PORT_DOMAINS: readonly string[] = ['hath.network'];
const MIN_UNPRIVILEGED_PORT = 1024;

/** HTTP statuses meaning the URL itself is stale (expired signature, removed page). */
const GONE_STATUSES: ReadonlySet<number> = new Set([403, 404, 410]);

export interface GalleryImage {
  readonly data: Buffer;
  /** File extension matching the served content type, without the dot. */
  readonly extension: string;
}

/**
 * `gone` means the URL will not work again and the gallery's metadata
 * should be refetched; `failed` covers transport faults, oversize bodies and
 * unsupported content types, which a retry of the same URL may survive.
 */
export type GalleryImageOutcome =
  | { readonly ok: true; readonly image: GalleryImage }
  | { readonly ok: false; readonly reason: 'gone' | 'failed' };

/** Metadata reads answer `Ok(null)` for a 404, so a removed gallery is not a fault. */
export interface GalleryHttp {
  getText(
    url: string,
    provider: string,
    timeoutMs: number,
  ): Promise<Result<string | null, LinkPreviewFailure>>;
  getJson(
    url: string,
    provider: string,
    timeoutMs: number,
  ): Promise<Result<unknown, LinkPreviewFailure>>;
  /** POST `body` as JSON and read a JSON answer, for APIs that only take POST (E-Hentai). */
  postJson(
    url: string,
    body: unknown,
    provider: string,
    timeoutMs: number,
  ): Promise<Result<unknown, LinkPreviewFailure>>;
  getImage(url: string, maxBytes: number, timeoutMs: number): Promise<GalleryImageOutcome>;
}

/** `url`'s port is the HTTPS default, or an unprivileged one on an {@link ANY_PORT_DOMAINS} host. */
const isAllowedPort = (url: URL): boolean => {
  if (url.port === '' || url.port === '443') return true;
  const host = url.hostname;
  return (
    Number(url.port) >= MIN_UNPRIVILEGED_PORT &&
    ANY_PORT_DOMAINS.some((domain) => host.endsWith(`.${domain}`))
  );
};

/** Refuse anything but credential-free HTTPS on an allowed port to a public host. */
export const isSafeGalleryUrl = (input: string): boolean => {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    isAllowedPort(url) &&
    !isUnsafeRedirectHost(url.hostname)
  );
};

const assertSafeUrl = (url: URL): void => {
  if (!isSafeGalleryUrl(url.href)) throw new Error('gallery: refusing unsafe URL');
};

const statusOf = (error: unknown): number | undefined =>
  error instanceof HttpError ? error.status : undefined;

/** The response's media type without parameters, lower-cased. */
const mediaType = (headers: Headers): string =>
  (headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

export const createGalleryHttp = (): GalleryHttp => {
  const dispatcher = createPublicDispatcher();

  /** Request options shared by every call: the guard, a deadline and the redirect policy. */
  const bounded = (
    url: string,
    timeoutMs: number,
    maxBytes: number,
    headers: Readonly<Record<string, string>>,
  ): HttpRequestOptions => {
    assertSafeUrl(new URL(url));
    return {
      timeoutMs,
      maxBytes,
      dispatcher,
      maxRedirects: MAX_REDIRECTS,
      onRedirect: assertSafeUrl,
      headers: { 'User-Agent': USER_AGENT, ...headers },
    };
  };

  const readJson = async (
    url: string,
    provider: string,
    timeoutMs: number,
    body?: unknown,
  ): Promise<Result<unknown, LinkPreviewFailure>> => {
    try {
      const options = bounded(url, timeoutMs, MAX_TEXT_BYTES, { Accept: 'application/json' });
      const response = await fetchJson(
        url,
        body === undefined ? options : { ...options, method: 'POST', json: body },
      );
      return ok(response.body);
    } catch (error: unknown) {
      if (statusOf(error) === 404) return ok(null);
      return err(translateLinkPreviewError(provider, error));
    }
  };

  return {
    getText: async (url, provider, timeoutMs) => {
      try {
        const response = await fetchText(
          url,
          bounded(url, timeoutMs, MAX_TEXT_BYTES, {
            Accept: 'text/html, application/javascript, */*',
          }),
        );
        return ok(response.body);
      } catch (error: unknown) {
        if (statusOf(error) === 404) return ok(null);
        return err(translateLinkPreviewError(provider, error));
      }
    },
    getJson: (url, provider, timeoutMs) => readJson(url, provider, timeoutMs),
    postJson: (url, body, provider, timeoutMs) => readJson(url, provider, timeoutMs, body),
    getImage: async (url, maxBytes, timeoutMs) => {
      try {
        const response = await fetchBuffer(
          url,
          bounded(url, timeoutMs, maxBytes, {
            Accept: 'image/webp, image/png, image/jpeg, image/gif',
          }),
        );
        const extension = IMAGE_EXTENSIONS[mediaType(response.headers)];
        const bytes = response.body;
        if (extension === undefined || bytes.length === 0) {
          return { ok: false, reason: 'failed' };
        }
        return { ok: true, image: { data: bytes, extension } };
      } catch (error: unknown) {
        const status = statusOf(error);
        return {
          ok: false,
          reason: status !== undefined && GONE_STATUSES.has(status) ? 'gone' : 'failed',
        };
      }
    },
  };
};
