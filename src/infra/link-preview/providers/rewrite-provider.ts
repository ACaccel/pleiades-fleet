/**
 * Template for proxy-rewrite providers (Twitter/X, Instagram, Threads,
 * Facebook): a post URL is rewritten onto a third-party embed proxy so
 * Discord unfurls it. Proxies die and vary per content, so the provider
 * validates first, probing its priority-ordered `proxyHosts` via
 * {@link OgClient} with the Discord crawler UA, and picks:
 *
 *   - the first host with a video — returned without reading later hosts;
 *   - else the first with a post image;
 *   - else the first whose only images are low-value stand-ins (an author
 *     avatar some proxies serve when they cannot resolve the post's media),
 *     which must lose to a real asset but still beat a bare title;
 *   - else the first with a title;
 *   - else `ok(null)`, so the orchestrator skips silently and no dead link is
 *     ever posted.
 *
 * A probe finally served from the source site (`sourceDomains`) is skipped
 * however good its metadata looks: the proxy punted, and what the source
 * serves this host (typically a login wall) says nothing about what Discord's
 * crawler gets.
 *
 * The hosts are probed concurrently and their answers read in list order, so
 * the list is a priority order and not a queue: a post waits for its slowest
 * host, at most `ctx.timeoutMs`, however long the list is. Per-host failures
 * are logged at debug and never end the walk. A provider that ends the walk
 * with nothing asks the hosts that failed transiently (timeout, 5xx, dropped
 * connection) once more, then logs one info line naming what every host
 * answered: production keeps info and above, and a skip is otherwise
 * invisible. Worst-case latency is therefore twice the timeout. A post
 * without video still waits for every host, because any of them may hold the
 * video, so a host that is slow to answer delays those posts and does not
 * belong in a list; one that keeps failing is benched (see `host-health.ts`).
 * Results stay neutral; this boundary must not import discord.js.
 */
import { ok, type Result } from '../../../core/result';

import { createHostHealth, type HostHealth } from '../host-health';
import type { OgClient, OpenGraphMeta } from '../og-client';
import type {
  LinkPreviewBuildContext,
  LinkPreviewFailure,
  LinkPreviewProvider,
  LinkPreviewProviderName,
  LinkPreviewResult,
} from '../types';

/** Preview quality of a probed candidate, best to worst. */
type CandidateQuality = 'video' | 'image' | 'weak-image' | 'text' | 'none';

/**
 * Placeholder text a proxy / source serves when the post is login-gated,
 * removed, region-blocked, or the proxy failed to fetch it — NOT a real
 * preview. Matched case-insensitively as a substring of `og:title` OR
 * `og:description`. Facebook's gated posts return "Log in or sign up to
 * view" (no media); vxReddit's error page returns the description "Failed
 * to get data from Reddit". Threads and its embed proxies serve a login
 * wall — in English or zh-TW depending on the page — that still carries a
 * generic Instagram logo as `og:image`, so without a marker it would score
 * as a usable image card. An Instagram proxy that cannot resolve a post
 * answers with its product name as the title and "Post not found" as the
 * description, or "Failed to get new postID from share URL" for an
 * unresolvable share link. vxTwitter answers a post it cannot fetch with
 * `og:title="vxTwitter / fixvx"` and "Failed to scan your link!". A Bilibili proxy reports a removed or blocked
 * video as "Error - Video Not Found". EmbedEZ proxies (redditez,
 * bilibiliez, ...) that cannot render a post fall back to their own
 * marketing blurb as the description. Scoring any of these as a usable
 * card would post a broken embed.
 */
const JUNK_MARKERS: readonly string[] = [
  'log in or sign up',
  'log into facebook',
  'see posts, photos and more on facebook',
  'log in to instagram',
  'login • instagram',
  'log in with your instagram',
  // i18n-ignore: upstream login-wall page titles matched verbatim, not bot copy.
  '使用你的 instagram 登入',
  // i18n-ignore: upstream login-wall page title matched verbatim, not bot copy.
  'threads • 登入',
  'threads • log in',
  "this content isn't available",
  'content not found',
  'post not found',
  'page not found',
  'video not found',
  'failed to get data from reddit',
  'failed to get new postid from share url',
  'failed to scan your link',
  'learn about the purpose of embedez',
];

/**
 * A title that opens with an HTTP error status (`404: ...`, `500 - ...`).
 * Some proxies render their upstream failure as the page title in whatever
 * language the upstream used, so the status prefix is the only stable
 * signal (bembedfix answers a missing video with `404:` and a Chinese
 * API error message).
 */
const HTTP_ERROR_TITLE = /^\s*[45]\d\d\s*[:\-–]/;

/**
 * Titles that are exactly an embed-proxy's own name — the placeholder it
 * serves as `og:title` on a fetch error (e.g. vxReddit returns
 * `og:title="vxReddit"` when Reddit's API call fails).
 */
const JUNK_EXACT_TITLES: ReadonlySet<string> = new Set([
  'vxreddit',
  'rxddit',
  'fxreddit',
  'vxtwitter / fixvx',
]);

const matchesJunkMarker = (text: string): boolean => {
  const normalized = text.toLowerCase();
  return JUNK_MARKERS.some((marker) => normalized.includes(marker));
};

/**
 * True when `title` is a known login-wall / not-found / proxy-error
 * placeholder rather than real post content. Pure + exported for unit tests.
 */
export const isJunkPreviewTitle = (title: string): boolean =>
  matchesJunkMarker(title) ||
  JUNK_EXACT_TITLES.has(title.trim().toLowerCase()) ||
  HTTP_ERROR_TITLE.test(title);

/**
 * A candidate whose only "content" is a junk placeholder (login-wall /
 * not-found / proxy-error) in its title or description. Exported so a
 * source that scrapes a page's own OpenGraph (e.g. the Facebook card
 * fallback) can reject the same gated placeholders before posting a card.
 */
export const isJunkPreview = (meta: OpenGraphMeta): boolean =>
  (meta.title !== undefined && isJunkPreviewTitle(meta.title)) ||
  (meta.description !== undefined && matchesJunkMarker(meta.description));

/**
 * True when `finalUrl` — where a probe was ultimately served from — sits on
 * one of the source site's registrable domains: the apex itself or any
 * subdomain (`www.`, `m.`, ...). An unparseable URL is not a source landing.
 * Pure + exported for unit tests.
 */
export const landsOnSource = (finalUrl: string, sourceDomains: readonly string[]): boolean => {
  let hostname: string;
  try {
    hostname = new URL(finalUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return sourceDomains.some((domain) => {
    const normalized = domain.toLowerCase();
    return hostname === normalized || hostname.endsWith(`.${normalized}`);
  });
};

/**
 * True when every image the candidate offers matches a low-value pattern,
 * i.e. none of them is the post's own media. A single non-matching image is
 * enough to treat the candidate as carrying a real asset.
 */
const hasOnlyLowValueImages = (images: readonly string[], patterns: readonly RegExp[]): boolean =>
  images.every((image) => patterns.some((pattern) => pattern.test(image)));

/**
 * Rank a candidate proxy's OpenGraph: a playable video beats a post image
 * beats a low-value image beats a text-only embed beats nothing usable. A
 * login-wall / not-found / proxy-error placeholder (with no video) scores
 * `none` so a broken card is never posted. Pure + exported so the selection
 * policy can be tested in isolation from the probe loop.
 *
 * `lowValueImagePatterns` (per-source, optional) match image URLs that a
 * proxy serves as a stand-in for missing post media — an author avatar, say.
 * A candidate offering nothing but those scores `weak-image` so it yields to
 * any proxy that resolved the real asset. Without patterns every image is
 * taken at face value.
 */
export const scoreMeta = (
  meta: OpenGraphMeta,
  lowValueImagePatterns?: readonly RegExp[],
): CandidateQuality => {
  if (meta.video !== undefined && meta.video.length > 0) return 'video';
  // A login-wall / not-found / proxy-error page carries no real content even
  // if it serves a generic logo image, so reject it before the image/text tiers.
  if (isJunkPreview(meta)) return 'none';
  if (meta.images.length > 0) {
    const weak =
      lowValueImagePatterns !== undefined &&
      lowValueImagePatterns.length > 0 &&
      hasOnlyLowValueImages(meta.images, lowValueImagePatterns);
    return weak ? 'weak-image' : 'image';
  }
  if (meta.title !== undefined && meta.title.length > 0) return 'text';
  return 'none';
};

interface RewriteSpec {
  readonly name: LinkPreviewProviderName;
  /** Pure predicate: does this URL point at a previewable post on this source? */
  readonly matches: (url: URL) => boolean;
  /**
   * Registrable domains of the source site itself (`instagram.com`; both
   * `twitter.com` and `x.com` for X). A candidate whose probe is finally
   * served from one of these, apex or subdomain, is a proxy that punted back
   * to the source and is skipped — see {@link landsOnSource}.
   */
  readonly sourceDomains: readonly string[];
  /** Priority-ordered embed-proxy hosts to probe. Assumed non-empty (zod `.nonempty()`). */
  readonly proxyHosts: readonly string[];
  /** Build the candidate proxy URL for one host (e.g. host-swap, keep/drop query). */
  readonly toProxyUrl: (url: URL, host: string) => string;
  /**
   * True for a link whose post is a video by definition. A preview chosen
   * without video is then flagged `videoExpected`, so the consumer can ask
   * again: proxies lose a post's video intermittently. Omit where a link does
   * not tell a video from a photo post.
   */
  readonly expectsVideo?: (url: URL) => boolean;
  /**
   * Image URLs matching any of these are stand-ins a proxy serves when it has
   * no post media (e.g. the author's avatar), demoting a candidate offering
   * only such images to `weak-image`. Omit where every image is post media.
   */
  readonly lowValueImagePatterns?: readonly RegExp[];
  /** Reject source-specific placeholders before they can qualify as text-only cards. */
  readonly isPlaceholder?: (meta: OpenGraphMeta) => boolean;
  /** Shared validation fetcher. */
  readonly ogClient: OgClient;
  /** Retain validated metadata when a source renders its own card. */
  readonly toResult?: (url: URL, candidate: string, meta: OpenGraphMeta) => LinkPreviewResult;
}

/** The chosen candidate and the tier it scored. */
export interface RewriteProbeResult {
  readonly preview: LinkPreviewResult;
  readonly quality: Exclude<CandidateQuality, 'none'>;
}

/** What one host answered, as the skip line reports it. */
interface HostOutcome {
  readonly host: string;
  /** A failure code with its status, a rejection reason, or the tier scored. */
  readonly result: string;
  /** The probe failed in a way a second request may not. */
  readonly transient: boolean;
}

interface WalkResult {
  readonly chosen: RewriteProbeResult | null;
  readonly outcomes: readonly HostOutcome[];
}

/**
 * True for a probe failure worth one more request: a deadline, an upstream
 * 5xx, or a transport error (reset, DNS), which carries no HTTP status. A
 * 4xx or a page without OpenGraph tags is the host's considered answer.
 */
const isTransientFailure = (error: LinkPreviewFailure): boolean => {
  if (error.code === 'LINK_PREVIEW_TIMEOUT' || error.code === 'LINK_PREVIEW_UPSTREAM_5XX') {
    return true;
  }
  if (error.code !== 'LINK_PREVIEW_FETCH_FAILED') return false;
  return !/^\d+$/.test(error.messageParams?.status ?? '');
};

const failureLabel = (error: LinkPreviewFailure): string => {
  const status = error.messageParams?.status;
  return status === undefined || status === '' ? error.code : `${error.code} ${status}`;
};

/** Record one probe's health and log a host being benched or coming back. */
const noteHealth = (
  spec: RewriteSpec,
  health: HostHealth,
  ctx: LinkPreviewBuildContext,
  host: string,
  transientFailure: boolean,
): void => {
  const change = health.record(host, transientFailure);
  if (change === 'benched') {
    ctx.logger?.warn(
      { provider: spec.name, host },
      'social-link-preview: proxy host keeps failing; leaving it out of probes for now',
    );
  } else if (change === 'recovered') {
    ctx.logger?.info(
      { provider: spec.name, host },
      'social-link-preview: proxy host answers again',
    );
  }
};

/** One host's answer, judged: what to report and what it offers. */
interface Verdict {
  readonly outcome: HostOutcome;
  /** Absent when the host offered nothing usable. */
  readonly offer?: RewriteProbeResult;
}

/**
 * Judge one host's answer. Runs for every answer as it arrives, read or not,
 * so the health memory and the per-host statistics see all of them.
 */
const judge = (
  spec: RewriteSpec,
  health: HostHealth,
  url: URL,
  ctx: LinkPreviewBuildContext,
  probe: { readonly host: string; readonly candidate: string; readonly startedMs: number },
  res: Result<OpenGraphMeta, LinkPreviewFailure>,
): Verdict => {
  const { host, candidate } = probe;
  const elapsedMs = Date.now() - probe.startedMs;
  if (!res.ok) {
    ctx.logger?.debug(
      { provider: spec.name, host, code: res.error.code },
      'social-link-preview: proxy probe failed, trying next host',
    );
    const transient = isTransientFailure(res.error);
    noteHealth(spec, health, ctx, host, transient);
    ctx.hostStats?.record(spec.name, host, transient ? 'failed' : 'unusable', elapsedMs);
    return { outcome: { host, result: failureLabel(res.error), transient } };
  }
  noteHealth(spec, health, ctx, host, false);
  if (res.value.finalUrl !== undefined && landsOnSource(res.value.finalUrl, spec.sourceDomains)) {
    // The proxy redirected back to the source: the metadata read there is
    // what the source serves to THIS host, not what Discord's crawler will
    // get (a login wall), so the candidate is unusable whatever it scored.
    ctx.logger?.debug(
      { provider: spec.name, host, finalUrl: res.value.finalUrl },
      'social-link-preview: proxy redirected back to the source site, trying next host',
    );
    ctx.hostStats?.record(spec.name, host, 'unusable', elapsedMs);
    return { outcome: { host, result: 'redirected to source', transient: false } };
  }
  if (spec.isPlaceholder?.(res.value) === true) {
    ctx.hostStats?.record(spec.name, host, 'unusable', elapsedMs);
    return { outcome: { host, result: 'placeholder', transient: false } };
  }
  const quality = scoreMeta(res.value, spec.lowValueImagePatterns);
  ctx.hostStats?.record(spec.name, host, quality === 'none' ? 'unusable' : quality, elapsedMs);
  const outcome = { host, result: quality, transient: false };
  if (quality === 'none') return { outcome };
  const preview = spec.toResult?.(url, candidate, res.value) ?? {
    kind: 'rewritten-url' as const,
    url: candidate,
    sourceUrl: url.href,
  };
  return { outcome, offer: { preview, quality } };
};

/**
 * Query parameter that makes a later attempt's proxy URL differ from the one
 * already posted. Embed proxies ignore unknown parameters, while the probe
 * cache and Discord's unfurl cache are both keyed by the whole URL.
 */
const RETRY_PARAM = 'r';

const withRetryMarker = (candidate: string, retry: number | undefined): string => {
  if (retry === undefined) return candidate;
  const marked = new URL(candidate);
  marked.searchParams.set(RETRY_PARAM, String(retry));
  return marked.href;
};

const walk = async (
  spec: RewriteSpec,
  health: HostHealth,
  url: URL,
  ctx: LinkPreviewBuildContext,
  hosts: readonly string[],
): Promise<WalkResult> => {
  const best: Partial<Record<RewriteProbeResult['quality'], LinkPreviewResult>> = {};
  const outcomes: HostOutcome[] = [];

  // Every host is asked at once and the answers are read in list order, so
  // the choice is the one a host-by-host walk would make while a slow or
  // dead host no longer delays the hosts listed after it.
  ctx.hostStats?.declare(spec.name, spec.proxyHosts);
  const asked = health.available(hosts);
  for (const host of hosts) {
    if (asked.includes(host)) continue;
    outcomes.push({ host, result: 'benched', transient: false });
    ctx.hostStats?.record(spec.name, host, 'benched', 0);
  }
  const verdicts = asked.map((host) => {
    const probe = {
      host,
      candidate: withRetryMarker(spec.toProxyUrl(url, host), ctx.retry),
      startedMs: Date.now(),
    };
    const verdict = spec.ogClient
      .fetch(probe.candidate, spec.name, ctx.timeoutMs)
      .then((res) => judge(spec, health, url, ctx, probe, res));
    // A video short-circuit leaves later verdicts unread; one that rejects
    // must not surface as an unhandled rejection.
    verdict.catch(() => undefined);
    return verdict;
  });

  for (const pending of verdicts) {
    const { outcome, offer } = await pending;
    outcomes.push(outcome);
    if (offer === undefined) continue;
    // Best possible — playable video. Short-circuit.
    if (offer.quality === 'video') return { chosen: offer, outcomes };
    // Neither image tier short-circuits: a later host may still hold the video.
    best[offer.quality] ??= offer.preview;
  }

  for (const quality of ['image', 'weak-image', 'text'] as const) {
    const preview = best[quality];
    if (preview !== undefined) return { chosen: { preview, quality }, outcomes };
  }
  return { chosen: null, outcomes };
};

/**
 * The walk a provider's `build` runs: every host once, then, when nothing was
 * usable, the transiently failed hosts once more. A final miss is logged at
 * info with each host's last answer.
 */
const probeWithRetry = async (
  spec: RewriteSpec,
  health: HostHealth,
  url: URL,
  ctx: LinkPreviewBuildContext,
): Promise<RewriteProbeResult | null> => {
  const first = await walk(spec, health, url, ctx, spec.proxyHosts);
  if (first.chosen !== null) return first.chosen;

  const retryHosts = first.outcomes.filter((o) => o.transient).map((o) => o.host);
  const second = retryHosts.length > 0 ? await walk(spec, health, url, ctx, retryHosts) : undefined;
  if (second !== undefined && second.chosen !== null) return second.chosen;

  const retried = new Map(second?.outcomes.map((o) => [o.host, o.result]));
  ctx.logger?.info(
    {
      provider: spec.name,
      url: url.href,
      hosts: first.outcomes.map((o) => ({ host: o.host, result: retried.get(o.host) ?? o.result })),
      retried: retryHosts.length,
    },
    'social-link-preview: no proxy offered a usable preview',
  );
  return null;
};

/**
 * The probe loop alone, reporting the tier of the candidate it chose. For a
 * source that decides between the proxy and its own rendering by what the
 * proxy can offer (X: a playable video or nothing).
 */
export const createRewriteProbe = (
  spec: RewriteSpec,
): ((url: URL, ctx: LinkPreviewBuildContext) => Promise<RewriteProbeResult | null>) => {
  const health = createHostHealth();
  return (url, ctx) =>
    walk(spec, health, url, ctx, spec.proxyHosts).then((result) => result.chosen);
};

export const createRewriteProvider = (spec: RewriteSpec): LinkPreviewProvider => {
  const health = createHostHealth();
  return {
    name: spec.name,
    canHandle: (url) => spec.matches(url),
    build: async (url, ctx): Promise<Result<LinkPreviewResult | null, LinkPreviewFailure>> => {
      const chosen = await probeWithRetry(spec, health, url, ctx);
      if (chosen === null) return ok(null);
      const { preview, quality } = chosen;
      const videoMissing =
        quality !== 'video' &&
        preview.kind === 'rewritten-url' &&
        spec.expectsVideo?.(url) === true;
      return ok(videoMissing ? { ...preview, videoExpected: true } : preview);
    },
  };
};
