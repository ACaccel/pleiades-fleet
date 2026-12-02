/**
 * E-Hentai page resolution. A gallery's page images are named only on each
 * page's own `/s/<pagekey>/<gid>-<n>` view, and the page keys only on the
 * gallery's thumbnail grid (`/g/<gid>/<token>/?p=<grid page>`), so reading
 * every page up front would cost one request per page. Instead each page
 * resolves when the reader is about to download it: its grid page is read
 * once per gallery read and kept with the gallery, then its view is read.
 *
 * E-Hentai temporarily bans addresses that request too fast, so every site
 * read goes through one small concurrency limit shared by the whole source.
 */
import type { Result } from '../../../core/result';
import type { LinkPreviewFailure } from '../types';
import { isSafeGalleryUrl, type GalleryHttp } from './http';

export const EHENTAI_PROVIDER = 'ehentai';
export const EHENTAI_SITE = 'https://e-hentai.org';
/** Site reads in flight at once, across every gallery. */
export const EHENTAI_MAX_CONCURRENT_READS = 2;

const GRID_LINK_RE = /https:\/\/e-hentai\.org\/s\/([0-9a-f]{10})\/(\d{1,9})-(\d{1,5})/g;
const IMAGE_RE = /<img\s[^>]*\bid="img"[^>]*>/i;
const SRC_RE = /\bsrc="([^"]+)"/i;
/** The placeholder E-Hentai serves instead of a page once the image quota is spent. */
const QUOTA_IMAGE_RE = /\/509s?\.gif$/i;

/**
 * Run at most `max` tasks at once; later ones wait in arrival order. A
 * finishing task hands its slot straight to the next waiter, so a caller
 * arriving in between cannot overtake it and exceed the limit.
 */
export const createConcurrencyLimit = (max: number) => {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) active -= 1;
      else next();
    }
  };
};

export type ConcurrencyLimit = ReturnType<typeof createConcurrencyLimit>;

/** Page keys a grid page lists for gallery `gid`, by 1-based page number. */
export const parseGridPageKeys = (html: string, gid: string): Map<number, string> => {
  const keys = new Map<number, string>();
  for (const match of html.matchAll(GRID_LINK_RE)) {
    if (match[2] === gid && match[1] !== undefined) keys.set(Number(match[3]), match[1]);
  }
  return keys;
};

/** The page image a `/s/` view shows, when it is a safe URL and not the quota placeholder. */
export const parsePageImageUrl = (html: string): string | undefined => {
  const tag = IMAGE_RE.exec(html)?.[0];
  const src = tag === undefined ? undefined : SRC_RE.exec(tag)?.[1]?.replace(/&amp;/g, '&');
  if (src === undefined || QUOTA_IMAGE_RE.test(src) || !isSafeGalleryUrl(src)) return undefined;
  return src;
};

export interface EhentaiPageIndex {
  /** Image URL candidates for 1-based `page`; empty when it cannot be resolved. */
  resolve(page: number, timeoutMs: number): Promise<readonly string[]>;
}

interface PageIndexInput {
  readonly http: GalleryHttp;
  readonly limit: ConcurrencyLimit;
  readonly gid: string;
  readonly token: string;
  /** Keys already known, from the first grid page and the link's own page. */
  readonly keys: ReadonlyMap<number, string>;
  /** Thumbnails per grid page, as the first grid page showed. */
  readonly perGridPage: number;
}

/** Read one site page through the shared limit. */
export const readSitePage = (
  http: GalleryHttp,
  limit: ConcurrencyLimit,
  url: string,
  timeoutMs: number,
): Promise<Result<string | null, LinkPreviewFailure>> =>
  limit(() => http.getText(url, EHENTAI_PROVIDER, timeoutMs));

/** The lazy page index of one gallery read; it lives as long as that gallery. */
export const createEhentaiPageIndex = (input: PageIndexInput): EhentaiPageIndex => {
  const { http, limit, gid, token } = input;
  const keys = new Map(input.keys);
  const grids = new Map<number, Promise<void>>();

  const loadGrid = (gridPage: number, timeoutMs: number): Promise<void> => {
    const pending = grids.get(gridPage);
    if (pending !== undefined) return pending;
    const url = `${EHENTAI_SITE}/g/${gid}/${token}/?p=${String(gridPage)}`;
    const load = readSitePage(http, limit, url, timeoutMs).then((result) => {
      const found =
        result.ok && result.value !== null ? parseGridPageKeys(result.value, gid) : new Map();
      for (const [page, key] of found) keys.set(page, key);
      // A failed read is retried by the next page that needs it.
      if (!result.ok) grids.delete(gridPage);
    });
    grids.set(gridPage, load);
    return load;
  };

  const resolve = async (page: number, timeoutMs: number): Promise<readonly string[]> => {
    if (!keys.has(page)) {
      await loadGrid(Math.floor((page - 1) / Math.max(input.perGridPage, 1)), timeoutMs);
    }
    const key = keys.get(page);
    if (key === undefined) return [];
    const view = await readSitePage(
      http,
      limit,
      `${EHENTAI_SITE}/s/${key}/${gid}-${String(page)}`,
      timeoutMs,
    );
    const url = view.ok && view.value !== null ? parsePageImageUrl(view.value) : undefined;
    return url === undefined ? [] : [url];
  };

  return {
    resolve: (page, timeoutMs) => resolve(page, timeoutMs).catch(() => []),
  };
};
