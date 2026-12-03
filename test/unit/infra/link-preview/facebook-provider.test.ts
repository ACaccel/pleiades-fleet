/**
 * Facebook provider paths the broader rewrite-provider suite leaves out:
 * short links that resolve somewhere unusable, source-owned fallback cards
 * and how a retried permalink merges with the source's own metadata.
 */
import { describe, expect, it, vi } from 'vitest';

import { err, isOk, ok, type Result } from '../../../../src/core/result';
import {
  createFacebookProvider,
  invalidResponseError,
  type LinkPreviewFailure,
  type LinkPreviewResult,
  type OgClient,
  type OpenGraphMeta,
} from '../../../../src/infra/link-preview';

const u = (href: string): URL => new URL(href);
const meta = (m: Partial<OpenGraphMeta> = {}): OpenGraphMeta => ({ images: [], ...m });
type MetaResult = Result<OpenGraphMeta, LinkPreviewFailure>;
type ResolveResult = Result<string, LinkPreviewFailure>;

const IMAGE = 'https://scontent.example/post.jpg';
const share = 'https://www.facebook.com/share/r/1AcYfs5CNq/';
const proxyShare = 'https://facebed.com/share/r/1AcYfs5CNq/';
const canonical = 'https://www.facebook.com/61585725097605/videos/866774919797953/';
const proxyCanonical = 'https://facebed.com/61585725097605/videos/866774919797953/';

const setup = (opts: {
  resolve?: Readonly<Record<string, ResolveResult>>;
  fetchByUrl?: Readonly<Record<string, MetaResult>>;
}) => {
  const fetch = vi.fn(
    async (url: string): Promise<MetaResult> => opts.fetchByUrl?.[url] ?? ok(meta()),
  );
  const resolveCanonical = vi.fn(
    async (url: string): Promise<ResolveResult> =>
      opts.resolve?.[url] ?? err(invalidResponseError('facebook')),
  );
  const provider = createFacebookProvider({
    proxyHosts: ['facebed.com'],
    ogClient: { fetch, resolveCanonical } as unknown as OgClient,
  });
  const build = async (href: string): Promise<LinkPreviewResult | null> => {
    const result = await provider.build(u(href), { timeoutMs: 1000 });
    if (!isOk(result)) throw new Error(`expected ok for ${href}`);
    return result.value;
  };
  return { build, fetch, resolveCanonical };
};

describe('facebook short links that resolve somewhere unusable', () => {
  it.each([
    ['an off-site host', 'https://evil.example/61585725097605/videos/866774919797953/'],
    ['another share link', 'https://www.facebook.com/share/v/OtherToken/'],
    ['a profile page', 'https://www.facebook.com/someuser'],
    ['text that is not a URL', 'not a url'],
  ])('probes the original share link when it resolves to %s', async (_name, resolved) => {
    const { build, fetch } = setup({
      resolve: { [share]: ok(resolved) },
      fetchByUrl: { [proxyShare]: ok(meta({ video: 'https://cdn.example/v.mp4' })) },
    });
    const preview = await build(share);
    expect(fetch).toHaveBeenCalledWith(proxyShare, 'facebook', 1000);
    expect(preview).toMatchObject({
      media: { url: 'https://cdn.example/v.mp4', fallbackUrl: proxyShare },
      sourceUrl: share,
    });
  });

  it('keeps the query of a resolved photo viewer link because it carries the id', async () => {
    const photo = 'https://www.facebook.com/photo/?fbid=123456&set=a.1&share_url=x';
    const proxyPhoto = 'https://facebed.com/photo/?fbid=123456&set=a.1&share_url=x';
    const { build, fetch } = setup({
      resolve: { [share]: ok(photo) },
      fetchByUrl: { [proxyPhoto]: ok(meta({ video: 'https://cdn.example/p.mp4' })) },
    });
    await build(share);
    expect(fetch).toHaveBeenCalledWith(proxyPhoto, 'facebook', 1000);
  });
});

describe('facebook links served by their own short host', () => {
  it('previews an fb.watch link through the proxy without touching the path', async () => {
    const { build, fetch } = setup({
      fetchByUrl: {
        'https://facebed.com/abc123/': ok(meta({ video: 'https://cdn.example/watch.mp4' })),
      },
    });
    const preview = await build('https://fb.watch/abc123/');
    expect(fetch).toHaveBeenCalledWith('https://facebed.com/abc123/', 'facebook', 1000);
    expect(preview).toMatchObject({
      kind: 'card',
      media: { url: 'https://cdn.example/watch.mp4', fallbackUrl: 'https://facebed.com/abc123/' },
      sourceUrl: 'https://fb.watch/abc123/',
    });
  });
});

describe('facebook source fallback card', () => {
  const post = 'https://www.facebook.com/page/posts/55';
  const proxyPost = 'https://facebed.com/page/posts/55';

  it('builds a card from the source page when the proxy has nothing', async () => {
    const { build, fetch } = setup({
      fetchByUrl: {
        [post]: ok(
          meta({
            title: 'Source title',
            description: 'Source text',
            images: [IMAGE, 'https://scontent.example/second.jpg'],
            authorName: 'Writer',
            authorUrl: 'https://www.facebook.com/writer',
            siteName: 'facebed by pi.kt\n👍 7 • 💬 2 • 🔁 1',
          }),
        ),
      },
    });
    expect(await build(post)).toEqual({
      kind: 'card',
      card: {
        url: post,
        title: 'Source title',
        description: 'Source text',
        imageUrl: IMAGE,
        imageUrls: [IMAGE, 'https://scontent.example/second.jpg'],
        siteName: 'Facebook',
        authorName: 'Writer',
        authorUrl: 'https://www.facebook.com/writer',
        engagement: { likes: 7, comments: 2, shares: 1 },
      },
      sourceUrl: post,
    });
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([proxyPost, post]);
  });

  it('refuses author links that are not source-owned https URLs', async () => {
    const { build } = setup({
      fetchByUrl: {
        [post]: ok(
          meta({
            title: 'Source title',
            url: 'https://www.facebook.com/hashtag/topic',
            authorName: 'Writer',
            authorUrl: 'http://www.facebook.com/writer',
          }),
        ),
      },
    });
    const preview = await build(post);
    expect(preview).toMatchObject({ kind: 'card', card: { url: post, authorName: 'Writer' } });
    expect((preview as { card: object }).card).not.toHaveProperty('authorUrl');
  });

  it('keeps a source-owned content link as the card URL', async () => {
    const permalink = 'https://www.facebook.com/page/posts/55/?ref=x';
    const { build } = setup({
      fetchByUrl: { [post]: ok(meta({ title: 'T', url: permalink })) },
    });
    expect(await build(post)).toMatchObject({ card: { url: permalink } });
  });

  it('reports the failure when the source page cannot be read', async () => {
    const failure = invalidResponseError('facebook');
    const fetch = vi.fn(async (url: string): Promise<MetaResult> =>
      url === post ? err(failure) : ok(meta()),
    );
    const provider = createFacebookProvider({
      proxyHosts: ['facebed.com'],
      ogClient: { fetch } as unknown as OgClient,
    });
    const result = await provider.build(u(post), { timeoutMs: 1000 });
    expect(result).toEqual(err(failure));
  });

  it.each([
    ['nothing usable', meta({ description: 'text only' })],
    ['a login wall', meta({ title: 'Log in or sign up to view', images: [IMAGE] })],
  ])('posts nothing when the source page offers %s', async (_name, source) => {
    const { build } = setup({ fetchByUrl: { [post]: ok(source) } });
    expect(await build(post)).toBeNull();
  });

  it('accepts a source page that only offers a video', async () => {
    const { build } = setup({
      fetchByUrl: { [post]: ok(meta({ video: 'https://cdn.example/only.mp4' })) },
    });
    expect(await build(post)).toMatchObject({
      kind: 'card',
      media: { url: 'https://cdn.example/only.mp4', fallbackUrl: post },
    });
  });

  it('enriches a bare proxy video from the source and keeps proxy engagement and extra images', async () => {
    const { build } = setup({
      fetchByUrl: {
        [proxyPost]: ok(
          meta({
            video: 'https://cdn.example/clip.mp4',
            images: [IMAGE],
            siteName: 'facebed by pi.kt\n👍 9 • 💬 1 • 🔁 0',
          }),
        ),
        [post]: ok(meta({ description: 'Only a description' })),
      },
    });
    expect(await build(post)).toMatchObject({
      card: {
        description: 'Only a description',
        imageUrl: IMAGE,
        engagement: { likes: 9, comments: 1, shares: 0 },
      },
      media: { url: 'https://cdn.example/clip.mp4' },
    });
  });

  it('takes the source title and author for a proxy video that reports no engagement', async () => {
    const { build } = setup({
      fetchByUrl: {
        [proxyPost]: ok(meta({ video: 'https://cdn.example/clip.mp4' })),
        [post]: ok(meta({ title: 'Source title', authorName: 'Writer' })),
      },
    });
    const preview = await build(post);
    expect(preview).toMatchObject({ card: { title: 'Source title', authorName: 'Writer' } });
    expect((preview as { card: object }).card).not.toHaveProperty('engagement');
  });

  it('keeps the proxy video card when the source page is a login wall or fails', async () => {
    const wall = setup({
      fetchByUrl: {
        [proxyPost]: ok(meta({ video: 'https://cdn.example/clip.mp4' })),
        [post]: ok(meta({ title: 'Log in or sign up to view' })),
      },
    });
    expect(await wall.build(post)).toMatchObject({
      card: { title: undefined },
      media: { url: 'https://cdn.example/clip.mp4' },
    });
    const failed = setup({
      fetchByUrl: {
        [proxyPost]: ok(meta({ video: 'https://cdn.example/clip.mp4' })),
        [post]: err(invalidResponseError('facebook')),
      },
    });
    expect(await failed.build(post)).toMatchObject({
      media: { url: 'https://cdn.example/clip.mp4' },
    });
    const bare = setup({
      fetchByUrl: {
        [proxyPost]: ok(meta({ video: 'https://cdn.example/clip.mp4' })),
        [post]: ok(meta({ images: [IMAGE] })),
      },
    });
    expect(await bare.build(post)).toMatchObject({ card: { title: undefined } });
  });
});

describe('facebook share link retried through its permalink', () => {
  const sourceMeta = (extra: Partial<OpenGraphMeta> = {}) =>
    meta({ title: 'Source title', images: [IMAGE], url: canonical, ...extra });
  const retryFixture = (proxy: Partial<OpenGraphMeta>, source: Partial<OpenGraphMeta>) =>
    setup({
      fetchByUrl: {
        [proxyShare]: ok(meta({ title: 'Log in or sign up to view' })),
        [share]: ok(sourceMeta(source)),
        [proxyCanonical]: ok(meta({ video: 'https://cdn.example/v.mp4', ...proxy })),
      },
    });

  it('fills missing proxy fields from the source card and keeps the source link', async () => {
    const { build } = retryFixture(
      {},
      {
        description: 'Source text',
        authorName: 'Writer',
        authorUrl: 'https://www.facebook.com/writer',
        siteName: 'facebed by pi.kt\n👍 3 • 💬 2 • 🔁 1',
        images: [IMAGE, 'https://scontent.example/b.jpg'],
      },
    );
    expect(await build(share)).toMatchObject({
      card: {
        url: canonical,
        title: 'Source title',
        description: 'Source text',
        imageUrl: IMAGE,
        imageUrls: [IMAGE, 'https://scontent.example/b.jpg'],
        authorName: 'Writer',
        authorUrl: 'https://www.facebook.com/writer',
        engagement: { likes: 3, comments: 2, shares: 1 },
      },
      media: { url: 'https://cdn.example/v.mp4', fallbackUrl: proxyCanonical },
      sourceUrl: share,
    });
  });

  it('prefers what the proxy card already carries', async () => {
    const { build } = retryFixture(
      {
        title: 'Proxy title',
        description: 'Proxy text',
        images: ['https://scontent.example/proxy.jpg'],
        authorName: 'Proxy writer',
        authorUrl: 'https://www.facebook.com/proxywriter',
        siteName: 'facebed by pi.kt\n👍 50 • 💬 5 • 🔁 4',
      },
      {
        description: 'Source text',
        authorName: 'Writer',
        authorUrl: 'https://www.facebook.com/writer',
        siteName: 'facebed by pi.kt\n👍 3 • 💬 2 • 🔁 1',
      },
    );
    expect(await build(share)).toMatchObject({
      card: {
        title: 'Proxy title',
        description: 'Proxy text',
        imageUrl: 'https://scontent.example/proxy.jpg',
        authorName: 'Proxy writer',
        authorUrl: 'https://www.facebook.com/proxywriter',
        engagement: { likes: 50, comments: 5, shares: 4 },
      },
    });
  });

  it('leaves optional fields out when neither side has them', async () => {
    const { build } = retryFixture({}, {});
    const preview = await build(share);
    expect(preview).toMatchObject({ card: { title: 'Source title' } });
    const card = (preview as unknown as { card: Record<string, unknown> }).card;
    expect(card).not.toHaveProperty('engagement');
    expect(card).not.toHaveProperty('authorName');
    expect(card).not.toHaveProperty('authorUrl');
  });

  it('keeps the source card when the permalink retry finds nothing', async () => {
    const { build, fetch } = setup({
      fetchByUrl: {
        [proxyShare]: ok(meta({ title: 'Log in or sign up to view' })),
        [share]: ok(sourceMeta()),
      },
    });
    expect(await build(share)).toMatchObject({
      kind: 'card',
      card: { url: canonical, title: 'Source title' },
      sourceUrl: share,
    });
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([proxyShare, share, proxyCanonical]);
  });

  it('does not retry when the source card points back at the same share link', async () => {
    const { build, fetch } = setup({
      fetchByUrl: {
        [proxyShare]: ok(meta({ title: 'Log in or sign up to view' })),
        [share]: ok(meta({ title: 'Source title', images: [IMAGE], url: share })),
      },
    });
    expect(await build(share)).toMatchObject({ card: { url: share } });
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([proxyShare, share]);
  });
});
