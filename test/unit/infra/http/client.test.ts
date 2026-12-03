/**
 * Behaviour of the shared outbound HTTP client at the wire, through nock's
 * `fetch` interception: status handling, the byte cap, hand-followed
 * redirects with their guard hook, error mapping and the stream reader.
 * Deadlines need a real socket that stalls, so they live in the
 * integration suite (`test/integration/infra/http/client.int.test.ts`).
 */
import { Readable } from 'node:stream';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import nock from 'nock';

import {
  HttpError,
  fetchBuffer,
  fetchJson,
  fetchStream,
  fetchText,
} from '../../../../src/infra/http';

const ORIGIN = 'https://api.example.test';

/** Await a rejection and return it as the {@link HttpError} it must be. */
const httpErrorOf = async (promise: Promise<unknown>): Promise<HttpError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
};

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

describe('fetchJson', () => {
  it('returns the parsed body, status and URL, sending query parameters', async () => {
    nock(ORIGIN)
      .get('/items')
      .query({ limit: '5', format: 'JSON' })
      .matchHeader('accept', 'application/json')
      .reply(200, { id: 7 });

    const response = await fetchJson(`${ORIGIN}/items`, { query: { limit: 5, format: 'JSON' } });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 7 });
    expect(response.url).toBe(`${ORIGIN}/items?limit=5&format=JSON`);
  });

  it('POSTs a JSON body with a JSON content type', async () => {
    nock(ORIGIN)
      .post('/chat', { messages: ['hi'] })
      .matchHeader('content-type', 'application/json')
      .reply(200, { ok: true });

    const response = await fetchJson(`${ORIGIN}/chat`, {
      method: 'POST',
      json: { messages: ['hi'] },
    });

    expect(response.body).toEqual({ ok: true });
  });

  it('answers an empty body as undefined and a non-JSON body as its text', async () => {
    nock(ORIGIN).get('/empty').reply(204);
    nock(ORIGIN).get('/html').reply(200, '<html>not json</html>');

    const empty = await fetchJson(`${ORIGIN}/empty`);
    const html = await fetchJson(`${ORIGIN}/html`);

    expect(empty).toMatchObject({ status: 204, body: undefined });
    expect(html.body).toBe('<html>not json</html>');
  });

  it('keeps a caller Accept header', async () => {
    nock(ORIGIN).get('/x').matchHeader('accept', 'text/plain').reply(200, '1');
    await fetchJson(`${ORIGIN}/x`, { headers: { Accept: 'text/plain' } });
  });
});

describe('status handling', () => {
  it('fails a non-2xx status with ERR_HTTP_STATUS and the status', async () => {
    nock(ORIGIN).get('/missing').reply(404, { error: 'nope' });

    const error = await httpErrorOf(fetchText(`${ORIGIN}/missing`));

    expect(error.code).toBe('ERR_HTTP_STATUS');
    expect(error.status).toBe(404);
  });

  it('accepts whatever `acceptStatus` allows', async () => {
    nock(ORIGIN).get('/gone').reply(410, 'gone');

    const response = await fetchText(`${ORIGIN}/gone`, { acceptStatus: (s) => s === 410 });

    expect(response).toMatchObject({ status: 410, body: 'gone' });
  });

  it('never puts the query, which may carry a key, in the error message', async () => {
    nock(ORIGIN).get('/data').query(true).reply(500);

    const error = await httpErrorOf(
      fetchJson(`${ORIGIN}/data`, { query: { Authorization: 'secret-key' } }),
    );

    expect(error.message).toContain('api.example.test/data');
    expect(error.message).not.toContain('secret-key');
  });
});

describe('byte cap', () => {
  it('refuses a declared Content-Length over the cap before reading', async () => {
    nock(ORIGIN).get('/big').reply(200, 'x'.repeat(10), { 'Content-Length': '10' });

    const error = await httpErrorOf(fetchBuffer(`${ORIGIN}/big`, { maxBytes: 9 }));

    expect(error.code).toBe('ERR_BODY_TOO_LARGE');
  });

  it('refuses an undeclared body once it streams past the cap', async () => {
    nock(ORIGIN)
      .get('/chunked')
      .reply(200, () => Readable.from(['a'.repeat(6), 'b'.repeat(6)]));

    const error = await httpErrorOf(fetchText(`${ORIGIN}/chunked`, { maxBytes: 10 }));

    expect(error.code).toBe('ERR_BODY_TOO_LARGE');
  });

  it('returns a body exactly at the cap', async () => {
    nock(ORIGIN).get('/fits').reply(200, Buffer.from('0123456789'));

    const response = await fetchBuffer(`${ORIGIN}/fits`, { maxBytes: 10 });

    expect(response.body.toString()).toBe('0123456789');
  });
});

describe('redirects', () => {
  it('follows redirects, offering each hop to onRedirect, and reports the final URL', async () => {
    nock(ORIGIN).get('/a').reply(301, '', { Location: '/b' });
    nock(ORIGIN).get('/b').reply(302, '', { Location: 'https://cdn.example.test/c' });
    nock('https://cdn.example.test').get('/c').reply(200, 'done');
    const hops: string[] = [];

    const response = await fetchText(`${ORIGIN}/a`, { onRedirect: (url) => hops.push(url.href) });

    expect(response.body).toBe('done');
    expect(response.url).toBe('https://cdn.example.test/c');
    expect(hops).toEqual([`${ORIGIN}/b`, 'https://cdn.example.test/c']);
  });

  it('fails past maxRedirects with ERR_TOO_MANY_REDIRECTS', async () => {
    nock(ORIGIN).get('/loop').times(2).reply(302, '', { Location: '/loop' });

    const error = await httpErrorOf(fetchText(`${ORIGIN}/loop`, { maxRedirects: 1 }));

    expect(error).toMatchObject({ code: 'ERR_TOO_MANY_REDIRECTS', status: 302 });
  });

  it('follows no redirect at all when maxRedirects is 0', async () => {
    nock(ORIGIN).get('/moved').reply(301, '', { Location: '/elsewhere' });

    const error = await httpErrorOf(fetchBuffer(`${ORIGIN}/moved`, { maxRedirects: 0 }));

    expect(error).toMatchObject({ code: 'ERR_TOO_MANY_REDIRECTS', status: 301 });
  });

  it('refuses a hop onRedirect throws on, keeping the reason as the cause', async () => {
    nock(ORIGIN).get('/r').reply(302, '', { Location: 'https://internal.example.test/' });
    const reason = new Error('disallowed host');

    const error = await httpErrorOf(
      fetchText(`${ORIGIN}/r`, {
        onRedirect: () => {
          throw reason;
        },
      }),
    );

    expect(error.code).toBe('ERR_REDIRECT_REFUSED');
    expect(error.cause).toBe(reason);
  });

  it('refuses a redirect to a non-http(s) scheme without asking onRedirect', async () => {
    nock(ORIGIN).get('/r').reply(302, '', { Location: 'file:///etc/passwd' });
    let asked = false;

    const error = await httpErrorOf(
      fetchText(`${ORIGIN}/r`, {
        onRedirect: () => {
          asked = true;
        },
      }),
    );

    expect(error.code).toBe('ERR_REDIRECT_REFUSED');
    expect(asked).toBe(false);
  });

  it('drops credential headers on a cross-origin hop but keeps them on the same origin', async () => {
    nock(ORIGIN)
      .get('/start')
      .matchHeader('authorization', 'Bearer t')
      .reply(302, '', { Location: '/same' });
    nock(ORIGIN)
      .get('/same')
      .matchHeader('authorization', 'Bearer t')
      .reply(302, '', { Location: 'https://other.example.test/end' });
    nock('https://other.example.test', { badheaders: ['authorization', 'cookie'] })
      .get('/end')
      .matchHeader('user-agent', 'ua')
      .reply(200, 'ok');

    const response = await fetchText(`${ORIGIN}/start`, {
      headers: { Authorization: 'Bearer t', Cookie: 'c=1', 'User-Agent': 'ua' },
    });

    expect(response.body).toBe('ok');
  });

  it('continues a POST answered with 303 as a GET without the body', async () => {
    nock(ORIGIN).post('/submit').reply(303, '', { Location: '/result' });
    nock(ORIGIN, { badheaders: ['content-type'] })
      .get('/result')
      .reply(200, { done: true });

    const response = await fetchJson(`${ORIGIN}/submit`, { method: 'POST', json: { a: 1 } });

    expect(response.body).toEqual({ done: true });
  });

  it('repeats a POST answered with 307', async () => {
    nock(ORIGIN).post('/submit').reply(307, '', { Location: '/again' });
    nock(ORIGIN).post('/again', { a: 1 }).reply(200, { done: true });

    const response = await fetchJson(`${ORIGIN}/submit`, { method: 'POST', json: { a: 1 } });

    expect(response.body).toEqual({ done: true });
  });
});

describe('transport failures', () => {
  it('surfaces the errno undici reported as the code, with the error as cause', async () => {
    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    nock(ORIGIN).get('/x').replyWithError(cause);

    const error = await httpErrorOf(fetchText(`${ORIGIN}/x`));

    expect(error.code).toBe('ECONNRESET');
    expect(error.status).toBeUndefined();
  });

  it('falls back to ERR_NETWORK when the failure carries no code', async () => {
    nock(ORIGIN).get('/x').replyWithError('boom');

    const error = await httpErrorOf(fetchText(`${ORIGIN}/x`));

    expect(error.code).toBe('ERR_NETWORK');
  });

  it('maps a caller abort that is not a timeout to ERR_CANCELED', async () => {
    const controller = new AbortController();
    controller.abort(new Error('shutting down'));

    const error = await httpErrorOf(fetchText(`${ORIGIN}/x`, { signal: controller.signal }));

    expect(error.code).toBe('ERR_CANCELED');
  });

  it('maps a caller timeout signal to ETIMEDOUT', async () => {
    const signal = AbortSignal.abort(new DOMException('late', 'TimeoutError'));

    const error = await httpErrorOf(fetchText(`${ORIGIN}/x`, { signal }));

    expect(error.code).toBe('ETIMEDOUT');
  });
});

describe('fetchStream', () => {
  it('streams the body with the response metadata', async () => {
    nock(ORIGIN)
      .get('/file')
      .reply(200, () => Readable.from(['ab', 'cd']), { 'Content-Type': 'video/mp4' });

    const response = await fetchStream(`${ORIGIN}/file`);
    const chunks: Buffer[] = [];
    for await (const chunk of response.body) chunks.push(chunk as Buffer);

    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.concat(chunks).toString()).toBe('abcd');
  });

  it('errors the stream once the body passes the cap', async () => {
    nock(ORIGIN)
      .get('/file')
      .reply(200, () => Readable.from(['a'.repeat(6), 'b'.repeat(6)]));

    const response = await fetchStream(`${ORIGIN}/file`, { maxBytes: 10 });
    const read = (async (): Promise<void> => {
      for await (const _chunk of response.body) {
        // Drain until the cap errors the stream.
      }
    })();

    const error = await httpErrorOf(read);
    expect(error.code).toBe('ERR_BODY_TOO_LARGE');
  });

  it('lets the caller abandon the body by destroying the stream', async () => {
    nock(ORIGIN).get('/file').reply(200, 'x'.repeat(1000));

    const response = await fetchStream(`${ORIGIN}/file`);
    response.body.destroy();

    expect(response.body.destroyed).toBe(true);
  });
});
