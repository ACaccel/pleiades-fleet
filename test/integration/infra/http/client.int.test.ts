/**
 * Deadlines and the address guard of the shared HTTP client against a real
 * local socket: behaviour nock cannot reproduce, because it never stalls a
 * body mid-stream or connects through a dispatcher's lookup.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HttpError,
  createPublicDispatcher,
  fetchStream,
  fetchText,
} from '../../../../src/infra/http';

let server: http.Server;
let base: string;
const open = new Set<http.ServerResponse>();

beforeAll(async () => {
  server = http.createServer((req, res) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    if (req.url === '/silent') return; // never answers
    if (req.url === '/trickle') {
      // Headers at once, then a byte every 50 ms forever.
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const timer = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(timer));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  for (const res of open) res.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const httpErrorOf = async (promise: Promise<unknown>): Promise<HttpError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
};

describe('total deadline', () => {
  it('times out a server that never answers', async () => {
    const error = await httpErrorOf(fetchText(`${base}/silent`, { timeoutMs: 200 }));
    expect(error.code).toBe('ETIMEDOUT');
  });

  it('times out a body that trickles past the deadline, headers notwithstanding', async () => {
    const started = Date.now();
    const error = await httpErrorOf(fetchText(`${base}/trickle`, { timeoutMs: 300 }));

    expect(error.code).toBe('ETIMEDOUT');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('errors a streamed body when the deadline passes mid-read', async () => {
    const response = await fetchStream(`${base}/trickle`, { timeoutMs: 300 });
    const read = (async (): Promise<void> => {
      for await (const _chunk of response.body) {
        // Keep reading until the deadline ends the stream.
      }
    })();

    const error = await httpErrorOf(read);
    expect(error.code).toBe('ETIMEDOUT');
  });

  it('serves a prompt answer well inside the deadline', async () => {
    const response = await fetchText(`${base}/ok`, { timeoutMs: 2_000 });
    expect(response.body).toBe('ok');
  });
});

describe('address guard dispatcher', () => {
  it('refuses a name that resolves to a loopback address before connecting', async () => {
    const port = (server.address() as AddressInfo).port;
    const dispatcher = createPublicDispatcher({
      resolve4: async () => ['127.0.0.1'],
      resolve6: async () => [],
    });

    const error = await httpErrorOf(
      fetchText(`http://internal.example.test:${String(port)}/ok`, { dispatcher }),
    );

    expect((error.cause as Error).message).toBe('Unsafe address');
  });
});
