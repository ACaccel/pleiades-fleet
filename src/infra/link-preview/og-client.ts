/**
 * OgClient — the link-preview layer's single, SSRF-safe network boundary.
 * Rewrite providers validate each candidate proxy URL with the Discord
 * crawler UA, so they observe what Discord's unfurl sees; the Bahamut provider
 * scrapes the source page; the X provider reads a JSON API
 * ({@link OgClient.fetchJson}) and confirms converted GIFs
 * ({@link OgClient.resolveGif}). Every failure lands on the Result's Err rail
 * (via {@link translateLinkPreviewError}) so callers can stay silent.
 *
 * Discord's unfurl accepts either an HTML page with OpenGraph tags or a
 * redirect straight to a `video/*` / `image/*` file (e.g. `kkinstagram` 302s a
 * reel to an Instagram CDN `*.mp4`). So a media `Content-Type` is itself a
 * valid preview and its body is never downloaded; anything else is read as
 * HTML up to `<head>` and scanned with a bounded regex. `finalUrl` is
 * reported because a proxy that cannot fetch a post tends to redirect back to
 * the source site, whose answer to this host says nothing about what it
 * serves Discord's crawler.
 *
 * SSRF mitigations (the initial host always comes from an operator or
 * provider allow-list; only the path and query are user-derived):
 *   - At most {@link SAFE_MAX_REDIRECTS} redirects are followed, because
 *     Discord's crawler follows them too, but {@link assertSafeRedirect}
 *     rejects any hop to a private / loopback / link-local literal host.
 *   - The body is streamed and capped at the `<head>` close or a byte limit,
 *     so a hostile or huge page cannot exhaust memory.
 *   - One deadline covers the request and the body read, so a slow trickle
 *     cannot stall the event handler.
 *   - Requests go through the shared client's address-guard dispatcher: names
 *     resolve through a bounded c-ares lookup, and every resolved address of
 *     every hop is screened before a socket connects, so a hostname that
 *     resolves to a private address (DNS rebinding, or a redirect to such a
 *     name) is refused.
 */
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

import { ok, err, type Result } from '../../core/result';
import {
  HttpError,
  createPublicDispatcher,
  fetchJson,
  fetchStream,
  isUnsafeRedirectHost,
  type AddressResolver,
  type HttpResponse,
} from '../http';

import { invalidResponseError, translateLinkPreviewError } from './error-translator';
import type { LinkPreviewFailure } from './types';

/** Subset of OpenGraph / Twitter-card tags we map into a preview. */
export interface OpenGraphMeta {
  readonly title?: string;
  readonly description?: string;
  /** All `og:image*` / `twitter:image` URLs in first-seen order; `[]` when none. */
  readonly images: readonly string[];
  /** Best video URL (`og:video:secure_url` > `og:video:url` > `og:video`), if any. */
  readonly video?: string;
  readonly url?: string;
  readonly siteName?: string;
  readonly authorName?: string;
  readonly authorUrl?: string;
  /**
   * URL the response was ultimately served from, after redirects (the
   * requested URL when there were none). Absent from a pure
   * {@link parseOpenGraph} result; `fetch` always sets it so a caller can
   * tell a proxy that served the page itself from one that redirected
   * elsewhere — in particular back to the source site.
   */
  readonly finalUrl?: string;
}

interface OgClientOptions {
  /**
   * Cap on the bytes read from an HTML body while scanning for `</head>`,
   * in bytes. The body is streamed and reading stops at the head close or
   * this cap (whichever comes first), so a multi-MB page (e.g. the ~900 KB
   * `instagram.com` fallback) never buffers in full. Media responses are
   * classified from headers and read no body at all. Default 512 KiB.
   */
  readonly maxContentLength?: number;
  /**
   * User-Agent sent with the request. Defaults to the Discord crawler UA
   * so embed-proxy hosts serve OpenGraph (they gate it behind a bot UA)
   * and we see exactly what Discord's crawler will see. Overridable for tests.
   */
  readonly userAgent?: string;
  /**
   * When > 0, successful fetches are cached by URL for this many ms. The
   * provider validation loop fans out across several proxy hosts per
   * message, so a small cache avoids hammering flaky proxies with repeated
   * probes for the same link. Default 0 (disabled) — tests opt in.
   */
  readonly cacheTtlMs?: number;
  /** Max cache entries before the oldest is evicted (FIFO). Default 256. */
  readonly cacheMaxEntries?: number;
  /** Injectable clock for deterministic cache-expiry tests. Default `Date.now`. */
  readonly now?: () => number;
  /** Injectable DNS resolver for tests. Default: a c-ares resolver with bounded timeouts. */
  readonly resolver?: AddressResolver;
}

const DEFAULT_MAX_CONTENT_LENGTH = 512 * 1024;
/**
 * Discord's crawler User-Agent. Embed-proxy hosts (fxtwitter, kkinstagram,
 * facebed, ...) serve OpenGraph only to a recognised bot UA and redirect
 * normal browsers to the source site; using this UA both unlocks the OG
 * payload and guarantees we observe exactly what Discord's unfurl will fetch.
 */
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';
/**
 * A plain desktop-browser User-Agent — the default for the redirect-chasing
 * methods ({@link OgClient.resolveCanonical}, {@link OgClient.resolveRedirectChain}).
 * Facebook serves the Discord crawler UA a ready-made OpenGraph card at the
 * share-link URL itself (HTTP 200, no redirect), so the crawler UA can never
 * observe the canonical permalink. A non-crawler UA instead receives Facebook's
 * 30x chain that resolves a `/share/<type>/<token>` short link to its canonical
 * `/<page>/videos/<id>/` (or `/reel/<id>`) permalink — the only form the embed
 * proxies can turn into a playable video. We follow that chain solely to read
 * the final URL; the cookieless destination page itself is discarded. The
 * Bilibili provider reuses the same chase to expand a `b23.tv` short link to
 * its canonical `bilibili.com/video/<BV|av>` URL.
 */
const RESOLVE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const DEFAULT_CACHE_MAX_ENTRIES = 256;
/**
 * Redirect hops to follow during a probe. Embed proxies commonly 301/302 to
 * a render host; Discord's crawler follows a few, so we match it. Bounded so
 * a redirect loop cannot stall the probe.
 */
const SAFE_MAX_REDIRECTS = 3;
/** Ceiling on a JSON API body; a single post measures a few kilobytes. */
const MAX_JSON_BYTES = 1024 * 1024;
/** Identifies the bot to a JSON API operator (see {@link OgClient.fetchJson}). */
const API_USER_AGENT = 'Pleiades-link-preview/1.0 (+https://github.com/ACaccel/pleiades-fleet)';
/** Only the head carries OpenGraph tags; cap parsing work regardless of body size. */
const HEAD_SCAN_LIMIT = 128 * 1024;
/** Once seen in the streamed body, the rest is irrelevant — stop reading. */
const HEAD_CLOSE_TAG = '</head>';

/**
 * Redirect guard for every request this client makes. Throws (refusing the
 * hop) when it targets a disallowed literal host; the shared client already
 * refuses non-`http(s)` schemes. The refusal surfaces on the Result's Err
 * rail, so the provider treats the host as failed and falls through to the
 * next candidate.
 */
const assertSafeRedirect = (target: URL): void => {
  if (isUnsafeRedirectHost(target.hostname)) {
    throw new Error(`link-preview: refusing redirect to disallowed host "${target.hostname}"`);
  }
};

/**
 * Abandon a response stream we will not read (a media body classified from
 * its Content-Type). A late error on a destroyed stream must not be allowed
 * to crash the process, so a no-op error listener is attached first.
 */
const discardStream = (stream: Readable): void => {
  stream.on('error', () => undefined);
  stream.destroy();
};

/** A redirect-target path/URL ending in a directly-embeddable media file. */
const VIDEO_FILE_RE = /\.(?:mp4|m4v|mov|webm)(?:$|[?#])/i;
const IMAGE_FILE_RE = /\.(?:jpe?g|png|gif|webp|bmp)(?:$|[?#])/i;

/**
 * Classify a recorded redirect chain by the first hop that targets a media
 * file. Some proxies (e.g. `kkinstagram`) 3xx the bot UA straight to a
 * `*.mp4` on a CDN; that redirect is itself proof Discord will embed a video.
 * Because DISCORD — not this bot — performs the unfurl, the evidence is the
 * redirect target, not our ability to reach the CDN (whose datacenter-IP
 * peering may time out for our host yet be open to Discord). So when the body
 * fetch fails, a media-file redirect still counts as a valid preview rather
 * than a dropped host. Returns the media meta, or undefined when no hop looks
 * like media (the failure then propagates normally).
 */
const classifyRedirectMedia = (targets: readonly string[]): OpenGraphMeta | undefined => {
  const video = targets.find((t) => VIDEO_FILE_RE.test(t));
  if (video !== undefined) return { images: [], video, url: video, finalUrl: video };
  const image = targets.find((t) => IMAGE_FILE_RE.test(t));
  if (image !== undefined) return { images: [image], url: image, finalUrl: image };
  return undefined;
};

/** Image-bearing meta keys, in preference order, collected into `images`. */
const IMAGE_KEYS = ['og:image', 'og:image:secure_url', 'og:image:url', 'twitter:image'] as const;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  '#x27': "'",
  nbsp: ' ',
};

/** Decode the small set of HTML entities that appear in OpenGraph content. */
export const decodeEntities = (value: string): string =>
  value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    const named = NAMED_ENTITIES[body.toLowerCase()];
    if (named !== undefined) return named;
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isNaN(code) ? match : String.fromCodePoint(code);
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isNaN(code) ? match : String.fromCodePoint(code);
    }
    return match;
  });

const META_TAG_RE = /<meta\b[^>]*>/gi;

/**
 * Extract an attribute value (double-quoted, single-quoted, or unquoted)
 * from a tag string. Some embed proxies emit unquoted OpenGraph attributes
 * (e.g. vxbilibili: `property=og:video`, `content=http://host/img.jpg`); a
 * quoted-only matcher would skip the tag entirely and lose its preview. An
 * unquoted value runs to the next whitespace or `>` (so it keeps a URL's
 * `:` / `/`), matching how a lenient HTML parser reads the attribute.
 */
const attr = (tag: string, name: string): string | undefined => {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(tag);
  if (m === null) return undefined;
  return decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
};

/**
 * Parse the OpenGraph / Twitter-card tags from an HTML string. Pure and
 * exported for unit tests. `og:*` wins over `twitter:*` for the same
 * field; the first occurrence of each tag wins.
 */
export const parseOpenGraph = (html: string): OpenGraphMeta => {
  const headEnd = html.indexOf('</head>');
  const scanned = (headEnd >= 0 ? html.slice(0, headEnd) : html).slice(0, HEAD_SCAN_LIMIT);

  const values = new Map<string, string>();
  const imageKeys = new Set<string>(IMAGE_KEYS);
  // Preserve every distinct image URL in document order for gallery cards.
  const images: string[] = [];
  const imageSeen = new Set<string>();

  for (const [tag] of scanned.matchAll(META_TAG_RE)) {
    const key = (attr(tag, 'property') ?? attr(tag, 'name'))?.toLowerCase();
    if (key === undefined) continue;
    const content = attr(tag, 'content');
    if (content === undefined || content.length === 0) continue;
    // First occurrence wins for scalars — keeps the canonical tag.
    if (!values.has(key)) values.set(key, content);
    if (imageKeys.has(key) && !imageSeen.has(content)) {
      imageSeen.add(content);
      images.push(content);
    }
  }

  const pick = (...keys: readonly string[]): string | undefined => {
    for (const key of keys) {
      const found = values.get(key);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  return {
    title: pick('og:title', 'twitter:title'),
    description: pick('og:description', 'twitter:description'),
    images,
    video: pick('og:video:secure_url', 'og:video:url', 'og:video'),
    url: pick('og:url'),
    siteName: pick('og:site_name'),
    ...(pick('author') === undefined ? {} : { authorName: pick('author') }),
    ...(pick('article:author') === undefined ? {} : { authorUrl: pick('article:author') }),
  };
};

/** The response's media type, lower-cased, or `''` when it declared none. */
const contentTypeOf = (response: HttpResponse<unknown>): string =>
  (response.headers.get('content-type') ?? '').toLowerCase();

interface CacheEntry {
  readonly value: OpenGraphMeta;
  readonly expiresAt: number;
}

export class OgClient {
  private readonly maxContentLength: number;
  private readonly userAgent: string;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;
  private readonly now: () => number;
  /** Insertion-ordered (Map preserves it) cache of successful fetches by URL. */
  private readonly cache = new Map<string, CacheEntry>();
  /** Address-guard dispatcher every request of this client goes through. */
  private readonly dispatcher: ReturnType<typeof createPublicDispatcher>;

  public constructor(options: OgClientOptions = {}) {
    this.maxContentLength = options.maxContentLength ?? DEFAULT_MAX_CONTENT_LENGTH;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.cacheTtlMs = options.cacheTtlMs ?? 0;
    this.cacheMaxEntries = options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
    this.dispatcher = createPublicDispatcher(options.resolver);
  }

  /**
   * Fetch `url` and parse its OpenGraph metadata. `provider` is the
   * source name used to tag any error. Returns `Err` on transport / HTTP
   * failure or when the page carries no usable OpenGraph tags. The result
   * carries `finalUrl`, the URL the response was served from after any
   * redirects, so the caller can tell where the metadata really came from.
   * Only successful results are cached (a transient outage self-heals on
   * the next call).
   */
  public async fetch(
    url: string,
    provider: string,
    timeoutMs: number,
  ): Promise<Result<OpenGraphMeta, LinkPreviewFailure>> {
    const cached = this.readCache(url);
    if (cached !== undefined) return ok(cached);

    const redirectTargets: string[] = [];
    try {
      const meta = await this.fetchFresh(url, timeoutMs, redirectTargets);
      this.writeCache(url, meta);
      return ok(meta);
    } catch (e: unknown) {
      // A proxy may 3xx straight to a media file on a CDN our host cannot
      // reach (but Discord can); the redirect target alone proves the media,
      // so treat it as a hit rather than a failed host.
      const media = classifyRedirectMedia(redirectTargets);
      if (media !== undefined) {
        this.writeCache(url, media);
        return ok(media);
      }
      return err(translateLinkPreviewError(provider, e));
    }
  }

  /**
   * GET `url` from a JSON API and return the parsed body, unvalidated — the
   * caller owns the schema. Used by the X provider to read a post from an
   * operator-configured FxTwitter-compatible API.
   *
   * Same contract as {@link fetch}: `url` is built from an operator-supplied
   * base and an id the caller already matched, every redirect hop is
   * screened by {@link assertSafeRedirect}, names resolve through the
   * bounded lookup, and the body is capped at {@link MAX_JSON_BYTES}. The
   * request identifies the bot rather than impersonating Discord's crawler:
   * an API needs no crawler UA, and a descriptive one lets the operator
   * attribute the traffic. Responses are not cached.
   */
  public async fetchJson(
    url: string,
    provider: string,
    timeoutMs: number,
  ): Promise<Result<unknown, LinkPreviewFailure>> {
    try {
      const response = await fetchJson(url, {
        timeoutMs,
        dispatcher: this.dispatcher,
        maxRedirects: SAFE_MAX_REDIRECTS,
        maxBytes: MAX_JSON_BYTES,
        onRedirect: assertSafeRedirect,
        headers: { 'User-Agent': API_USER_AGENT, Accept: 'application/json' },
      });
      return ok(response.body);
    } catch (e: unknown) {
      return err(translateLinkPreviewError(provider, e));
    }
  }

  /**
   * GET `url` and return the URL it was finally served from when the
   * response is a GIF, without reading the body. Used by the X provider to
   * confirm an operator-configured conversion service has rendered a GIF
   * before a card links it: the request also warms the service's cache, so
   * Discord's own fetch of the same URL is not the slow first conversion.
   *
   * Same contract as {@link fetchJson}: `url` is built from an operator base
   * and a path the caller derived from API data, every redirect hop is
   * screened by {@link assertSafeRedirect}, and names resolve through the
   * bounded lookup. Any other content type is an `INVALID_RESPONSE`.
   */
  public async resolveGif(
    url: string,
    provider: string,
    timeoutMs: number,
  ): Promise<Result<string, LinkPreviewFailure>> {
    try {
      const response = await this.open(url, timeoutMs, API_USER_AGENT, 'image/gif');
      discardStream(response.body);
      return contentTypeOf(response).startsWith('image/gif')
        ? ok(response.url)
        : err(invalidResponseError(provider));
    } catch (e: unknown) {
      return err(translateLinkPreviewError(provider, e));
    }
  }

  /**
   * Follow `url`'s redirect chain (with a plain browser UA) and return the
   * final URL, without reading the body. Used to expand an opaque short /
   * share link into the canonical permalink an embed proxy can actually
   * preview — by the Facebook provider for a `/share/<type>/<token>` link and
   * by the Bilibili provider for a `b23.tv` short link.
   *
   * Contract mirrors {@link fetch}: the caller MUST have matched `url`
   * against its own host allow-list first (so the initial host is never
   * arbitrary user input), and every redirect hop is screened by the same
   * {@link assertSafeRedirect} SSRF guard. The body stream is discarded
   * immediately — only the post-redirect URL is of interest — so a heavy or
   * login-gated destination page costs nothing to read.
   *
   * @param provider Source name used to tag any error on the Err rail
   *   (defaults to `'facebook'`, the original caller).
   */
  public async resolveCanonical(
    url: string,
    timeoutMs: number,
    provider: string = 'facebook',
  ): Promise<Result<string, LinkPreviewFailure>> {
    try {
      return ok(await this.chaseRedirects(url, timeoutMs, RESOLVE_USER_AGENT, []));
    } catch (e: unknown) {
      return err(translateLinkPreviewError(provider, e));
    }
  }

  /**
   * Follow `url`'s redirect chain and return EVERY hop's target URL, in order
   * (an empty array when the response did not redirect). The body is never
   * read.
   *
   * Why the whole chain rather than the landing URL {@link resolveCanonical}
   * returns: a source may mint a single-use token into its short link and
   * reject that token on the follow-up request, bouncing the chase to a
   * generic error page. The permalink then exists only as an INTERMEDIATE hop,
   * and the landing URL carries nothing a proxy can preview. Scanning every
   * hop also absorbs a legacy-domain 301 that precedes the real expansion, so
   * a short link needing two hops costs the caller nothing extra.
   *
   * `userAgent` overrides the default browser UA because redirect behaviour is
   * routinely UA-discriminated: a source may answer a full desktop-browser UA
   * with a client-side-routed application shell (HTTP 200, no `Location` at
   * all) that resolves the link in the browser, where no server-side chase can
   * observe it, while a plainer UA still receives the 30x. The caller picks
   * the UA its source is known to redirect for.
   *
   * Contract mirrors {@link fetch}: the caller MUST have matched `url` against
   * its own host allow-list first (so the initial host is never arbitrary user
   * input), and every hop is screened by the same {@link assertSafeRedirect}
   * SSRF guard. A transport failure after at least one hop was recorded still
   * returns `Ok` — the recorded hops already identify the permalink, the same
   * salvage {@link fetch} performs for a media-file redirect — so only a
   * failure with no hops at all lands on the Err rail.
   */
  public async resolveRedirectChain(
    url: string,
    timeoutMs: number,
    provider: string,
    userAgent: string = RESOLVE_USER_AGENT,
  ): Promise<Result<readonly string[], LinkPreviewFailure>> {
    const hops: string[] = [];
    try {
      await this.chaseRedirects(url, timeoutMs, userAgent, hops);
      return ok(hops);
    } catch (e: unknown) {
      if (hops.length > 0) return ok(hops);
      return err(translateLinkPreviewError(provider, e));
    }
  }

  /**
   * The redirect chase both public resolvers are built on: one GET with the
   * given UA, at most {@link SAFE_MAX_REDIRECTS} hops (each screened by the
   * SSRF guard and appended to `hops`), the destination body discarded
   * unread, and the post-redirect URL returned. Throws the transport error so
   * each caller can apply its own salvage and Err mapping.
   */
  private async chaseRedirects(
    url: string,
    timeoutMs: number,
    userAgent: string,
    hops: string[],
  ): Promise<string> {
    // A non-crawler UA by default: the source only emits the short ->
    // canonical redirect for a browser-like UA (the crawler UA gets a 200
    // page).
    const response = await this.open(url, timeoutMs, userAgent, 'text/html', hops);
    discardStream(response.body);
    return response.url;
  }

  /**
   * One streamed GET through the address guard, following at most
   * {@link SAFE_MAX_REDIRECTS} hops, each screened by
   * {@link assertSafeRedirect} and appended to `hops` when given. The body is
   * left unread for the caller to classify or discard; `maxBytes` is
   * unbounded because every caller stops reading on its own.
   */
  private open(
    url: string,
    timeoutMs: number,
    userAgent: string,
    accept: string,
    hops?: string[],
  ): Promise<HttpResponse<Readable>> {
    return fetchStream(url, {
      timeoutMs,
      dispatcher: this.dispatcher,
      maxRedirects: SAFE_MAX_REDIRECTS,
      maxBytes: Number.POSITIVE_INFINITY,
      onRedirect: (target) => {
        assertSafeRedirect(target);
        hops?.push(target.href);
      },
      headers: { 'User-Agent': userAgent, Accept: accept },
    });
  }

  /**
   * Perform the network probe and classify the response. A `video/*` /
   * `image/*` Content-Type is itself the preview (Discord embeds the file
   * its crawler is redirected to), so no body is downloaded; anything else
   * is read as HTML and its `<head>` parsed for OpenGraph tags. Every
   * redirect hop is appended to `redirectTargets` so the caller can still
   * recognise a media-file redirect when the body fetch itself fails.
   */
  private async fetchFresh(
    url: string,
    timeoutMs: number,
    redirectTargets: string[],
  ): Promise<OpenGraphMeta> {
    // Stream so a media body is never pulled and a large HTML page is read
    // only up to its <head> (bounded in `readHead`). Each redirect hop's
    // target is recorded for media-file recognition on failure.
    const response = await this.open(url, timeoutMs, this.userAgent, 'text/html', redirectTargets);
    const stream = response.body;
    const contentType = contentTypeOf(response);
    const finalUrl = response.url;

    if (contentType.startsWith('video/')) {
      discardStream(stream);
      return { images: [], video: finalUrl, url: finalUrl, finalUrl };
    }
    if (contentType.startsWith('image/')) {
      discardStream(stream);
      return { images: [finalUrl], url: finalUrl, finalUrl };
    }
    const html = await this.readHead(stream);
    return { ...parseOpenGraph(html), finalUrl };
  }

  /**
   * Read a streamed HTML body only as far as the `</head>` close (or the
   * configured byte cap), then stop and destroy the stream. Resolves with
   * whatever was read when the request deadline expires mid-body — an empty
   * / partial head simply yields no usable tags, which the caller treats as
   * "no media". Any other read failure rejects.
   */
  private readHead(stream: Readable): Promise<string> {
    const byteCap = this.maxContentLength;
    return new Promise<string>((resolve, reject) => {
      const decoder = new StringDecoder('utf8');
      let html = '';
      let bytes = 0;
      let settled = false;
      const conclude = (action: () => void): void => {
        if (settled) return;
        settled = true;
        stream.destroy();
        action();
      };
      const finish = (): void => conclude(() => resolve(html + decoder.end()));
      const fail = (e: Error): void =>
        e instanceof HttpError && e.code === 'ETIMEDOUT' ? finish() : conclude(() => reject(e));

      stream.on('data', (chunk: Buffer) => {
        html += decoder.write(chunk);
        bytes += chunk.length;
        // Stop as soon as the <head> closes or the cap is hit — never buffer
        // a multi-MB body (e.g. the ~900 KB instagram.com fallback page).
        if (bytes >= byteCap || html.includes(HEAD_CLOSE_TAG)) finish();
      });
      stream.once('end', finish);
      stream.once('error', fail);
    });
  }

  private readCache(url: string): OpenGraphMeta | undefined {
    if (this.cacheTtlMs <= 0) return undefined;
    const entry = this.cache.get(url);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(url);
      return undefined;
    }
    return entry.value;
  }

  private writeCache(url: string, value: OpenGraphMeta): void {
    if (this.cacheTtlMs <= 0) return;
    // Evict the oldest entry (first inserted) when at capacity.
    if (this.cache.size >= this.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(url, { value, expiresAt: this.now() + this.cacheTtlMs });
  }
}
