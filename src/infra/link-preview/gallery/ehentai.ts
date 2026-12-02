/**
 * E-Hentai source. Metadata and the gallery's existence come from the
 * official JSON API; page images resolve lazily, one page at a time, as the
 * reader needs them (see `./ehentai-pages`).
 *
 * A gallery is addressed by its numeric gid and 10-hex-character token, so
 * its id is `<gid>-<token>`. A single-page link (`/s/<pagekey>/<gid>-<n>`)
 * carries no token: it parses to `s<pagekey>-<gid>-<n>`, and the read first
 * asks the API for the token. exhentai.org links need a login there, so
 * they are read through e-hentai.org instead; a gallery not published on
 * e-hentai.org then reads as missing. Requests carry no cookie, so a
 * gallery behind E-Hentai's content warning also reads as missing.
 */
import { z } from 'zod';

import { err, ok, type Result } from '../../../core/result';
import { invalidResponseError } from '../error-translator';
import { decodeEntities } from '../og-client';
import type { Gallery, GalleryTagGroup, LinkPreviewFailure } from '../types';
import {
  createConcurrencyLimit,
  createEhentaiPageIndex,
  EHENTAI_MAX_CONCURRENT_READS,
  EHENTAI_PROVIDER,
  EHENTAI_SITE,
  parseGridPageKeys,
  readSitePage,
} from './ehentai-pages';
import type { GalleryHttp } from './http';
import type { GalleryRef, GallerySource } from './source';

const API_URL = 'https://api.e-hentai.org/api.php';
const HOSTS: ReadonlySet<string> = new Set([
  'e-hentai.org',
  'www.e-hentai.org',
  'exhentai.org',
  'www.exhentai.org',
]);
const GALLERY_PATH_RE = /^\/g\/(\d{1,9})\/([0-9a-f]{10})(?:\/.*)?$/;
const PAGE_PATH_RE = /^\/s\/([0-9a-f]{10})\/(\d{1,9})-(\d{1,4})\/?$/;
/** A gallery id, as the reader stores it. */
const GALLERY_ID_RE = /^(\d{1,9})-([0-9a-f]{10})$/;
/** A single-page link's id, before its token is known. */
const PAGE_ID_RE = /^s([0-9a-f]{10})-(\d{1,9})-(\d{1,4})$/;
/** The reader's page numbers are at most four digits; longer galleries are cut there. */
const MAX_PAGES = 9999;
/** Namespaces shown, in display order; tags in any other namespace join `tag`. */
const TAG_ORDER = [
  'parody',
  'character',
  'artist',
  'group',
  'cosplayer',
  'language',
  'female',
  'male',
  'mixed',
  'other',
  'tag',
] as const;

const metadataSchema = z.object({
  gmetadata: z.array(
    z.object({
      title: z.string().optional(),
      title_jpn: z.string().optional(),
      filecount: z.coerce.number().int().nonnegative().optional(),
      posted: z.coerce.number().int().nonnegative().optional(),
      expunged: z.boolean().optional(),
      tags: z.array(z.string()).default([]),
      error: z.string().optional(),
    }),
  ),
});

const tokenSchema = z.object({
  tokenlist: z.array(z.object({ token: z.string().optional(), error: z.string().optional() })),
});

const clean = (value: string | undefined): string | undefined => {
  const text = value === undefined ? '' : decodeEntities(value).trim();
  return text.length > 0 ? text : undefined;
};

/** `namespace:name` tags grouped by namespace, in {@link TAG_ORDER}. */
const groupEhentaiTags = (tags: readonly string[]): GalleryTagGroup[] => {
  const groups = new Map<string, string[]>();
  for (const tag of tags) {
    const split = tag.indexOf(':');
    const namespace = split < 0 ? 'tag' : tag.slice(0, split);
    const type = (TAG_ORDER as readonly string[]).includes(namespace) ? namespace : 'tag';
    const name = split < 0 ? tag : tag.slice(split + 1);
    if (name.length > 0) groups.set(type, [...(groups.get(type) ?? []), name]);
  }
  return TAG_ORDER.flatMap((type) => {
    const names = groups.get(type);
    return names === undefined ? [] : [{ type, names }];
  });
};

export const createEhentaiSource = (http: GalleryHttp): GallerySource => {
  const limit = createConcurrencyLimit(EHENTAI_MAX_CONCURRENT_READS);

  /** The token of the gallery a single-page link belongs to; `Ok(null)` when there is none. */
  const tokenOf = async (
    gid: string,
    pageKey: string,
    page: string,
    timeoutMs: number,
  ): Promise<Result<string | null, LinkPreviewFailure>> => {
    const body = { method: 'gtoken', pagelist: [[Number(gid), pageKey, Number(page)]] };
    const result = await http.postJson(API_URL, body, EHENTAI_PROVIDER, timeoutMs);
    if (!result.ok || result.value === null) return result.ok ? ok(null) : result;
    const parsed = tokenSchema.safeParse(result.value);
    if (!parsed.success) return err(invalidResponseError(EHENTAI_PROVIDER));
    const token = parsed.data.tokenlist[0]?.token;
    return ok(token !== undefined && /^[0-9a-f]{10}$/.test(token) ? token : null);
  };

  const read = async (
    gid: string,
    token: string,
    knownKeys: ReadonlyMap<number, string>,
    timeoutMs: number,
  ): Promise<Result<Gallery | null, LinkPreviewFailure>> => {
    const id = `${gid}-${token}`;
    const body = { method: 'gdata', gidlist: [[Number(gid), token]], namespace: 1 };
    const [api, grid] = await Promise.all([
      http.postJson(API_URL, body, EHENTAI_PROVIDER, timeoutMs),
      readSitePage(http, limit, `${EHENTAI_SITE}/g/${gid}/${token}/`, timeoutMs),
    ]);
    if (!api.ok) return api;
    if (!grid.ok) return grid;
    if (api.value === null || grid.value === null) return ok(null);
    const parsed = metadataSchema.safeParse(api.value);
    if (!parsed.success) return err(invalidResponseError(EHENTAI_PROVIDER));
    const data = parsed.data.gmetadata[0];
    const title = clean(data?.title) ?? clean(data?.title_jpn);
    const count = Math.min(data?.filecount ?? 0, MAX_PAGES);
    if (data === undefined || data.error !== undefined || data.expunged === true) return ok(null);
    // The grid lists no page when the gallery is removed, warned or not on e-hentai.org.
    const gridKeys = parseGridPageKeys(grid.value, gid);
    if (title === undefined || count === 0 || !gridKeys.has(1)) return ok(null);
    const pages = createEhentaiPageIndex({
      http,
      limit,
      gid,
      token,
      keys: new Map([...gridKeys, ...knownKeys]),
      perGridPage: gridKeys.size,
    });
    const japanese = clean(data.title_jpn);
    return ok({
      source: EHENTAI_PROVIDER,
      id,
      url: `${EHENTAI_SITE}/g/${gid}/${token}/`,
      title,
      ...(japanese === undefined || japanese === title ? {} : { subtitle: japanese }),
      tags: groupEhentaiTags(data.tags),
      pages: Array.from({ length: count }, (_, index) => ({
        urls: [],
        resolve: (pageTimeoutMs: number) => pages.resolve(index + 1, pageTimeoutMs),
      })),
      ...(data.posted === undefined ? {} : { uploadedAt: data.posted * 1000 }),
    });
  };

  return {
    name: EHENTAI_PROVIDER,
    parse: (url: URL): GalleryRef | undefined => {
      if (!HOSTS.has(url.hostname.toLowerCase())) return undefined;
      const gallery = GALLERY_PATH_RE.exec(url.pathname);
      if (gallery !== null) return { id: `${gallery[1] ?? ''}-${gallery[2] ?? ''}` };
      const page = PAGE_PATH_RE.exec(url.pathname);
      if (page === null) return undefined;
      const [, key = '', gid = '', number = ''] = page;
      return Number(number) < 1
        ? undefined
        : { id: `s${key}-${gid}-${number}`, page: Number(number) };
    },
    fetch: async (id, timeoutMs) => {
      const gallery = GALLERY_ID_RE.exec(id);
      if (gallery !== null) return read(gallery[1] ?? '', gallery[2] ?? '', new Map(), timeoutMs);
      const page = PAGE_ID_RE.exec(id);
      if (page === null) return ok(null);
      const [, key = '', gid = '', number = ''] = page;
      const token = await tokenOf(gid, key, number, timeoutMs);
      if (!token.ok || token.value === null) return token.ok ? ok(null) : token;
      return read(gid, token.value, new Map([[Number(number), key]]), timeoutMs);
    },
  };
};
