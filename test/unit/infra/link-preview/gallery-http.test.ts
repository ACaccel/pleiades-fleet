/**
 * Unit tests for the gallery HTTP client's outcome mapping: a removed
 * resource reads as `null` (not a fault), stale image URLs read as `gone`
 * so the reader refetches metadata, and unsupported or oversize image
 * bodies are refused. Requests are answered by nock through the real fetch
 * client; the SSRF screen runs for real, and a refused URL never reaches
 * the wire (nock refuses any unmatched connection).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import nock from 'nock';

import { createGalleryHttp } from '../../../../src/infra/link-preview/gallery/http';

beforeAll(() => {
  if (!nock.isActive()) nock.activate();
  nock.disableNetConnect();
});
afterEach(() => {
  expect(nock.pendingMocks()).toEqual([]);
  nock.cleanAll();
});
afterAll(() => {
  nock.enableNetConnect();
  nock.restore();
});

describe('createGalleryHttp', () => {
  it('reads text and treats a 404 as a missing resource', async () => {
    const http = createGalleryHttp();
    nock('https://www.wnacg.com')
      .get('/a.html')
      .matchHeader('user-agent', /^Pleiades-link-preview/)
      .reply(200, '<h2>t</h2>', { 'Content-Type': 'text/html' });
    expect(await http.getText('https://www.wnacg.com/a.html', 'wnacg', 1000)).toEqual({
      ok: true,
      value: '<h2>t</h2>',
    });
    nock('https://nhentai.net').get('/api/v2/galleries/1').reply(404, { error: 'gone' });
    expect(await http.getJson('https://nhentai.net/api/v2/galleries/1', 'nhentai', 1000)).toEqual({
      ok: true,
      value: null,
    });
    nock('https://www.wnacg.com').get('/a.html').reply(503);
    expect((await http.getText('https://www.wnacg.com/a.html', 'wnacg', 1000)).ok).toBe(false);
  });

  it('posts a JSON body to APIs that only take POST', async () => {
    const http = createGalleryHttp();
    const body = { method: 'gdata', gidlist: [[1, 'aaaaaaaaaa']] };
    nock('https://api.e-hentai.org')
      .post('/api.php', body)
      .matchHeader('content-type', 'application/json')
      .reply(200, { gmetadata: [] });
    expect(await http.postJson('https://api.e-hentai.org/api.php', body, 'ehentai', 1000)).toEqual({
      ok: true,
      value: { gmetadata: [] },
    });
  });

  it('downloads from a Hentai@Home node on its own port, but no other odd port', async () => {
    const http = createGalleryHttp();
    nock('https://a.b.hath.network:20050')
      .get('/h/x.jpg')
      .reply(200, Buffer.from([1]), { 'Content-Type': 'image/jpeg' });
    expect((await http.getImage('https://a.b.hath.network:20050/h/x.jpg', 10, 1000)).ok).toBe(true);
    expect((await http.getImage('https://img.example.net:20050/x.jpg', 10, 1000)).ok).toBe(false);
  });

  it('downloads a supported image and names its extension', async () => {
    const http = createGalleryHttp();
    nock('https://i1.nhentai.net')
      .get('/a.webp')
      .reply(200, Buffer.from([1, 2, 3]), { 'Content-Type': 'image/webp; charset=binary' });
    const outcome = await http.getImage('https://i1.nhentai.net/a.webp', 10, 1000);
    expect(outcome).toEqual({
      ok: true,
      image: { data: Buffer.from([1, 2, 3]), extension: 'webp' },
    });
  });

  it('classifies stale URLs as gone and other failures as failed', async () => {
    const http = createGalleryHttp();
    const host = nock('https://img.example.net');
    host.get('/a.jpg').reply(403);
    expect(await http.getImage('https://img.example.net/a.jpg', 10, 1000)).toEqual({
      ok: false,
      reason: 'gone',
    });
    host.get('/a.jpg').replyWithError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    expect(await http.getImage('https://img.example.net/a.jpg', 10, 1000)).toEqual({
      ok: false,
      reason: 'failed',
    });
    host.get('/a.jpg').reply(200, Buffer.alloc(4), { 'Content-Type': 'text/html' });
    expect(await http.getImage('https://img.example.net/a.jpg', 10, 1000)).toEqual({
      ok: false,
      reason: 'failed',
    });
    host.get('/a.jpg').reply(200, Buffer.alloc(11), { 'Content-Type': 'image/jpeg' });
    expect(await http.getImage('https://img.example.net/a.jpg', 10, 1000)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('refuses a redirect to an unsafe host', async () => {
    const http = createGalleryHttp();
    nock('https://img.example.net')
      .get('/a.jpg')
      .reply(302, '', { Location: 'https://127.0.0.1/a.jpg' });
    expect(await http.getImage('https://img.example.net/a.jpg', 10, 1000)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('never requests a private address', async () => {
    const http = createGalleryHttp();
    expect(await http.getImage('https://10.0.0.1/a.jpg', 10, 1000)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });
});
