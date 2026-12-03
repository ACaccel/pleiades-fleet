/**
 * Unit tests for the E-Hentai gallery source: link recognition, metadata
 * mapping from a recorded API answer, the removed / expunged / unavailable
 * paths, single-page links, and lazy page resolution with its grid-page
 * reuse and the source-wide concurrency limit. Fixtures under
 * `test/fixtures/ehentai/` are trimmed captures of a non-explicit gallery;
 * a fake `GalleryHttp` keeps the suite offline.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { GalleryReaderService } from '../../../../src/application/gallery-reader/service';
import { err, ok, type Result } from '../../../../src/core/result';
import {
  createEhentaiSource,
  createGalleryPreviewProvider,
  invalidResponseError,
  type Gallery,
  type GalleryHttp,
  type LinkPreviewFailure,
} from '../../../../src/infra/link-preview';
import { parsePageImageUrl } from '../../../../src/infra/link-preview/gallery/ehentai-pages';
import gdata from '../../../fixtures/ehentai/gdata-618395.json';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'ehentai');
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');
const GRID = fixture('gallery-618395.html');
const PAGE_2 = fixture('page-618395-2.html');

const API = 'https://api.e-hentai.org/api.php';
const SITE = 'https://e-hentai.org';
const ID = '618395-0439fa3666';
const GRID_URL = `${SITE}/g/618395/0439fa3666/`;
const PAGE_2_URL = `${SITE}/s/8db045702f/618395-2`;
const PAGE_2_IMAGE =
  'https://osozhez.alsuvrpioikk.hath.network:20050/h/a2781878d651a2359c230d28e9d29618e053cb1c-90828-1280-1735-wbp/keystamp=1700000000-0000000000;fileindex=31049863;xres=1280/IMG_0033.webp';

const u = (href: string): URL => new URL(href);

type Answer = unknown | (() => Promise<Result<unknown, LinkPreviewFailure>>);

/**
 * Text routes by URL; API routes by the posted `method`. A function route
 * answers itself, so a test can hold a request open.
 */
const fakeHttp = (
  text: Record<string, Answer>,
  api: Record<string, Answer> = {},
): GalleryHttp & { calls: string[] } => {
  const calls: string[] = [];
  const answer = async (key: string, routes: Record<string, Answer>) => {
    const route = routes[key];
    if (typeof route === 'function') return (await route()) as Result<never, LinkPreviewFailure>;
    if (!(key in routes)) return err(invalidResponseError('test'));
    return ok(route as never);
  };
  return {
    calls,
    getText: vi.fn(async (url: string) => {
      calls.push(url);
      return answer(url, text);
    }),
    getJson: vi.fn(async () => err(invalidResponseError('test'))),
    postJson: vi.fn(async (url: string, body: unknown) => {
      const method = (body as { method: string }).method;
      calls.push(`${url}#${method}`);
      return answer(method, api);
    }),
    getImage: vi.fn(async () => ({ ok: false as const, reason: 'failed' as const })),
  };
};

const metadata = (patch: Record<string, unknown> = {}) => ({
  gmetadata: [{ ...gdata.gmetadata[0], ...patch }],
});

/** A synthetic grid page listing `pages` of gallery 7 with token `aaaaaaaaaa`. */
const syntheticGrid = (pages: readonly number[]): string =>
  pages
    .map(
      (page) =>
        `<a href="https://e-hentai.org/s/${page.toString(16).padStart(10, '0')}/7-${String(page)}"></a>`,
    )
    .join('');
const syntheticPage = (page: number): string =>
  `<img id="img" src="https://n${String(page)}.example.hath.network:2333/h/${String(page)}.webp" />`;

const fetched = async (source: ReturnType<typeof createEhentaiSource>, id: string) => {
  const result = await source.fetch(id, 1000);
  if (!result.ok || result.value === null) throw new Error('expected a gallery');
  return result.value;
};

const resolvePage = (gallery: Gallery, page: number): Promise<readonly string[]> =>
  gallery.pages[page - 1]?.resolve?.(1000) ?? Promise.resolve([]);

describe('ehentai source: links', () => {
  const source = createEhentaiSource(fakeHttp({}));

  it('recognises gallery links on e-hentai.org and exhentai.org', () => {
    expect(source.parse(u(GRID_URL))).toEqual({ id: ID });
    expect(source.parse(u('https://e-hentai.org/g/618395/0439fa3666'))).toEqual({ id: ID });
    expect(source.parse(u('https://www.e-hentai.org/g/618395/0439fa3666/?p=1'))).toEqual({
      id: ID,
    });
    expect(source.parse(u('https://exhentai.org/g/618395/0439fa3666/'))).toEqual({ id: ID });
  });

  it('recognises single-page links and starts at their page', () => {
    expect(source.parse(u(PAGE_2_URL))).toEqual({ id: 's8db045702f-618395-2', page: 2 });
    expect(source.parse(u('https://exhentai.org/s/8db045702f/618395-2'))).toEqual({
      id: 's8db045702f-618395-2',
      page: 2,
    });
    expect(source.parse(u('https://e-hentai.org/s/8db045702f/618395-0'))).toBeUndefined();
  });

  it('ignores every other link', () => {
    for (const href of [
      'https://e-hentai.org/',
      'https://e-hentai.org/tag/parody:touhou+project',
      'https://e-hentai.org/g/618395/',
      'https://e-hentai.org/g/618395/0439FA3666/',
      'https://e-hentai.org/g/618395/0439fa366/',
      'https://e-hentai.org/s/8db045702f/618395',
      'https://forums.e-hentai.org/g/618395/0439fa3666/',
      'https://e-hentai.org.example/g/618395/0439fa3666/',
    ]) {
      expect(source.parse(u(href))).toBeUndefined();
    }
  });
});

describe('ehentai source: metadata', () => {
  it('maps the API answer and reads only the API and the first grid page', async () => {
    const http = fakeHttp({ [GRID_URL]: GRID }, { gdata: metadata() });
    const gallery = await fetched(createEhentaiSource(http), ID);
    expect(gallery).toMatchObject({
      source: 'ehentai',
      id: ID,
      url: GRID_URL,
      title:
        '(Kouroumu 8) [Handful☆Happiness! (Fuyuki Nanahara)] TOUHOU GUNMANIA A2 (Touhou Project)',
      subtitle: gdata.gmetadata[0]?.title_jpn,
      tags: [
        { type: 'parody', names: ['touhou project'] },
        {
          type: 'character',
          names: [
            'hong meiling',
            'marisa kirisame',
            'reimu hakurei',
            'sanae kochiya',
            'youmu konpaku',
          ],
        },
        { type: 'artist', names: ['nanahara fuyuki'] },
        { type: 'group', names: ['handful happiness'] },
        { type: 'language', names: ['japanese'] },
        { type: 'other', names: ['artbook', 'full color'] },
      ],
      uploadedAt: 1_376_110_208_000,
    });
    expect(gallery.pages).toHaveLength(20);
    expect(gallery.pages.every((page) => page.urls.length === 0 && page.resolve)).toBe(true);
    expect(http.calls).toEqual([`${API}#gdata`, GRID_URL]);
  });

  it('decodes entities, drops an identical subtitle and files unknown namespaces as tags', async () => {
    const http = fakeHttp(
      { [GRID_URL]: GRID },
      {
        gdata: metadata({
          title: 'A &amp; B',
          title_jpn: 'A & B',
          tags: ['female:glasses', 'reclass:doujinshi', 'plain'],
        }),
      },
    );
    const gallery = await fetched(createEhentaiSource(http), ID);
    expect(gallery.title).toBe('A & B');
    expect(gallery.subtitle).toBeUndefined();
    expect(gallery.tags).toEqual([
      { type: 'female', names: ['glasses'] },
      { type: 'tag', names: ['doujinshi', 'plain'] },
    ]);
  });

  it.each([
    ['an expunged gallery', { gdata: metadata({ expunged: true }) }, GRID],
    ['a wrong token', { gdata: { gmetadata: [{ gid: 618395, error: 'Key missing' }] } }, GRID],
    ['an empty gallery', { gdata: metadata({ filecount: '0' }) }, GRID],
    ['a gallery not on e-hentai.org', { gdata: metadata() }, 'Key missing, or incorrect key.'],
    ['a removed grid page', { gdata: metadata() }, null],
  ])('answers null for %s', async (_, api, grid) => {
    const http = fakeHttp({ [GRID_URL]: grid }, api);
    expect(await createEhentaiSource(http).fetch(ID, 1000)).toEqual(ok(null));
  });

  it('answers null for an id it never writes, without a request', async () => {
    const http = fakeHttp({});
    expect(await createEhentaiSource(http).fetch('618395', 1000)).toEqual(ok(null));
    expect(http.calls).toEqual([]);
  });

  it('fails on an upstream fault or an unexpected API body', async () => {
    const down = fakeHttp({ [GRID_URL]: GRID }, {});
    expect((await createEhentaiSource(down).fetch(ID, 1000)).ok).toBe(false);
    const malformed = fakeHttp({ [GRID_URL]: GRID }, { gdata: { gmetadata: 'x' } });
    expect((await createEhentaiSource(malformed).fetch(ID, 1000)).ok).toBe(false);
  });

  it('looks up the token of a single-page link and keeps the canonical id', async () => {
    const http = fakeHttp(
      { [GRID_URL]: GRID },
      { gtoken: { tokenlist: [{ gid: 618395, token: '0439fa3666' }] }, gdata: metadata() },
    );
    const provider = createGalleryPreviewProvider(createEhentaiSource(http));
    const result = await provider.build(u(PAGE_2_URL), { timeoutMs: 1000 });
    expect(result.ok && result.value?.kind === 'gallery' && result.value.gallery.id).toBe(ID);
    expect(result.ok && result.value?.kind === 'gallery' && result.value.startPage).toBe(2);
    expect(http.calls).toEqual([`${API}#gtoken`, `${API}#gdata`, GRID_URL]);
  });

  it('answers null when the API knows no gallery for a single-page link', async () => {
    const http = fakeHttp({}, { gtoken: { tokenlist: [{ gid: 1, error: 'Invalid page.' }] } });
    expect(await createEhentaiSource(http).fetch('s8db045702f-618395-2', 1000)).toEqual(ok(null));
  });
});

describe('ehentai source: further edge cases', () => {
  const PAGE_ID = 's8db045702f-618395-2';

  it('falls back to the japanese title and leaves out a missing upload time and empty tag names', async () => {
    const http = fakeHttp(
      { [GRID_URL]: GRID },
      {
        gdata: metadata({
          title: '   ',
          title_jpn: 'Only Japanese',
          posted: undefined,
          tags: ['female:', 'female:glasses'],
        }),
      },
    );
    const gallery = await fetched(createEhentaiSource(http), ID);
    expect(gallery.title).toBe('Only Japanese');
    expect(gallery.subtitle).toBeUndefined();
    expect(gallery).not.toHaveProperty('uploadedAt');
    expect(gallery.tags).toEqual([{ type: 'female', names: ['glasses'] }]);
  });

  it('answers null for a gallery without any usable title', async () => {
    const http = fakeHttp(
      { [GRID_URL]: GRID },
      { gdata: metadata({ title: undefined, title_jpn: undefined }) },
    );
    expect(await createEhentaiSource(http).fetch(ID, 1000)).toEqual(ok(null));
  });

  it('answers null when the API has no entry for the gallery', async () => {
    const http = fakeHttp({ [GRID_URL]: GRID }, { gdata: { gmetadata: [] } });
    expect(await createEhentaiSource(http).fetch(ID, 1000)).toEqual(ok(null));
  });

  it('answers null when the API has nothing for the gallery', async () => {
    const noApi = fakeHttp({ [GRID_URL]: GRID }, { gdata: null });
    expect(await createEhentaiSource(noApi).fetch(ID, 1000)).toEqual(ok(null));
  });

  it('passes a failed grid page read through', async () => {
    const http = fakeHttp({}, { gdata: metadata() });
    expect((await createEhentaiSource(http).fetch(ID, 1000)).ok).toBe(false);
  });

  it('passes a failed token lookup through for a single-page link', async () => {
    const http = fakeHttp({}, {});
    expect((await createEhentaiSource(http).fetch(PAGE_ID, 1000)).ok).toBe(false);
  });

  it('answers null when the token lookup has no answer', async () => {
    const http = fakeHttp({}, { gtoken: null });
    expect(await createEhentaiSource(http).fetch(PAGE_ID, 1000)).toEqual(ok(null));
  });

  it('fails on an unexpected token lookup body', async () => {
    const http = fakeHttp({}, { gtoken: { tokenlist: 'x' } });
    expect((await createEhentaiSource(http).fetch(PAGE_ID, 1000)).ok).toBe(false);
  });

  it.each([
    ['a token of the wrong length', { tokenlist: [{ token: 'abc' }] }],
    ['a missing token', { tokenlist: [{}] }],
    ['an empty list', { tokenlist: [] }],
  ])('answers null for %s', async (_name, gtoken) => {
    const http = fakeHttp({}, { gtoken });
    expect(await createEhentaiSource(http).fetch(PAGE_ID, 1000)).toEqual(ok(null));
  });
});

describe('ehentai source: lazy pages', () => {
  it('resolves one page with one view read, from the grid it already holds', async () => {
    const http = fakeHttp({ [GRID_URL]: GRID, [PAGE_2_URL]: PAGE_2 }, { gdata: metadata() });
    const gallery = await fetched(createEhentaiSource(http), ID);
    expect(await resolvePage(gallery, 2)).toEqual([PAGE_2_IMAGE]);
    expect(http.calls).toEqual([`${API}#gdata`, GRID_URL, PAGE_2_URL]);
  });

  it('reads a later grid page once, for every page it lists', async () => {
    const grid7 = 'https://e-hentai.org/g/7/aaaaaaaaaa/';
    const routes: Record<string, string> = {
      [grid7]: syntheticGrid([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      [`${grid7}?p=4`]: syntheticGrid([41, 42, 43, 44, 45]),
    };
    for (const page of [41, 42, 45]) {
      routes[`${SITE}/s/${page.toString(16).padStart(10, '0')}/7-${String(page)}`] =
        syntheticPage(page);
    }
    const http = fakeHttp(routes, { gdata: metadata({ filecount: '45' }) });
    const gallery = await fetched(createEhentaiSource(http), '7-aaaaaaaaaa');
    const [first, second] = await Promise.all([resolvePage(gallery, 41), resolvePage(gallery, 42)]);
    expect(first).toEqual(['https://n41.example.hath.network:2333/h/41.webp']);
    expect(second).toEqual(['https://n42.example.hath.network:2333/h/42.webp']);
    expect(await resolvePage(gallery, 45)).toEqual([
      'https://n45.example.hath.network:2333/h/45.webp',
    ]);
    expect(http.calls.filter((url) => url.includes('?p='))).toEqual([`${grid7}?p=4`]);
    expect(http.calls.filter((url) => url.includes('/s/'))).toHaveLength(3);
  });

  it('yields no candidate for an unreadable page and retries a failed grid read', async () => {
    const grid7 = 'https://e-hentai.org/g/7/aaaaaaaaaa/';
    let gridFails = true;
    const http = fakeHttp(
      {
        [grid7]: syntheticGrid([1, 2]),
        [`${grid7}?p=1`]: async () =>
          gridFails ? err(invalidResponseError('test')) : ok(syntheticGrid([3])),
        [`${SITE}/s/0000000003/7-3`]: '<p>Invalid page.</p>',
      },
      { gdata: metadata({ filecount: '3' }) },
    );
    const gallery = await fetched(createEhentaiSource(http), '7-aaaaaaaaaa');
    expect(await resolvePage(gallery, 3)).toEqual([]);
    gridFails = false;
    expect(await resolvePage(gallery, 3)).toEqual([]);
    expect(http.calls.filter((url) => url.includes('?p=1'))).toHaveLength(2);
    expect(http.calls.filter((url) => url.includes('/s/'))).toHaveLength(1);
  });

  it('keeps at most two site reads in flight across galleries', async () => {
    let active = 0;
    let peak = 0;
    const slow = (body: string) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return ok(body);
    };
    const grid7 = 'https://e-hentai.org/g/7/aaaaaaaaaa/';
    const routes: Record<string, Answer> = {
      [grid7]: syntheticGrid([1, 2, 3, 4, 5, 6]),
    };
    for (let page = 1; page <= 6; page += 1) {
      routes[`${SITE}/s/${page.toString(16).padStart(10, '0')}/7-${String(page)}`] = slow(
        syntheticPage(page),
      );
    }
    const http = fakeHttp(routes, { gdata: metadata({ filecount: '6' }) });
    const gallery = await fetched(createEhentaiSource(http), '7-aaaaaaaaaa');
    const resolved = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((page) => resolvePage(gallery, page)),
    );
    expect(resolved.every((urls) => urls.length === 1)).toBe(true);
    expect(peak).toBe(2);
  });
});

describe('ehentai source in the gallery reader', () => {
  it('opens a single-page link at its page, resolving only that page', async () => {
    const http = fakeHttp(
      { [GRID_URL]: GRID, [PAGE_2_URL]: PAGE_2 },
      { gtoken: { tokenlist: [{ gid: 618395, token: '0439fa3666' }] }, gdata: metadata() },
    );
    const getImage = vi.fn(async () => ({
      ok: true as const,
      image: { data: Buffer.from([1]), extension: 'webp' },
    }));
    const source = createEhentaiSource(http);
    const service = new GalleryReaderService({
      sources: [source],
      http: { getImage },
      prefetchPages: 0,
      cacheMaxBytes: 1024,
      maxImageBytes: 64,
      imageTimeoutMs: 1000,
      metadataTimeoutMs: 1000,
    });
    const preview = await createGalleryPreviewProvider(source).build(u(PAGE_2_URL), {
      timeoutMs: 1000,
    });
    if (!preview.ok || preview.value?.kind !== 'gallery') throw new Error('expected a gallery');
    service.remember(preview.value.gallery);

    const outcome = await service.loadPage('ehentai', ID, preview.value.startPage);
    expect(outcome.status === 'ok' && outcome.page).toBe(2);
    expect(getImage).toHaveBeenCalledWith(PAGE_2_IMAGE, 64, 1000);
    expect(http.calls.filter((url) => url.includes('/s/'))).toEqual([PAGE_2_URL]);
  });
});

describe('ehentai page parsing', () => {
  it('reads the page image and refuses the quota placeholder and unsafe hosts', () => {
    expect(parsePageImageUrl(PAGE_2)).toBe(PAGE_2_IMAGE);
    expect(parsePageImageUrl('<img id="img" src="https://ehgt.org/g/509.gif" />')).toBeUndefined();
    expect(
      parsePageImageUrl('<img id="img" src="https://10.0.0.1:2333/h/a.jpg" />'),
    ).toBeUndefined();
    expect(parsePageImageUrl('<img src="https://a.hath.network:2333/h/a.jpg" />')).toBeUndefined();
  });
});
