/**
 * Contract test for the OgClient DNS-rebinding guard at the real HTTP
 * boundary (nock + the shared fetch client). Only the first hop is stubbed;
 * every other host falls through to a real socket, whose `lookup` is the
 * injected fake resolver behind the unsafe-address filter. A refused hop
 * therefore shows up as an Err whose host the resolver was asked about, and
 * never as a connect.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import nock from 'nock';

import { OgClient } from '../../../src/infra/link-preview';
import type { LinkPreviewFailure } from '../../../src/infra/link-preview/types';
import { HttpError, type AddressResolver } from '../../../src/infra/http';
import { isErr, isOk, type Result } from '../../../src/core/result';

/** The guard's own refusal, not a DNS or connect failure that merely looks similar. */
const expectUnsafeAddressRefusal = (result: Result<unknown, LinkPreviewFailure>): void => {
  expect(isErr(result)).toBe(true);
  if (!isErr(result)) return;
  const failure = result.error.cause;
  expect(failure).toBeInstanceOf(HttpError);
  expect(((failure as HttpError).cause as Error | undefined)?.message).toBe('Unsafe address');
};

const resolverFor = (v4: Record<string, string[]>, v6: Record<string, string[]> = {}) => {
  const resolve4 = vi.fn(async (host: string) => v4[host] ?? []);
  const resolve6 = vi.fn(async (host: string) => v6[host] ?? []);
  const resolver: AddressResolver = { resolve4, resolve6 };
  return { resolver, resolve4, resolve6 };
};

describe('OgClient resolution-time address guard', () => {
  beforeAll(() => {
    if (!nock.isActive()) nock.activate();
    nock.enableNetConnect();
  });
  afterEach(() => {
    nock.cleanAll();
  });
  afterAll(() => {
    nock.restore();
  });

  it.each([
    ['private IPv4', { 'evil.example': ['10.0.0.5'] }, {}],
    ['loopback IPv4', { 'evil.example': ['127.0.0.1'] }, {}],
    ['link-local metadata IPv4', { 'evil.example': ['169.254.169.254'] }, {}],
    ['IPv6 unique-local', {}, { 'evil.example': ['fd00::1'] }],
    ['IPv6 loopback', {}, { 'evil.example': ['::1'] }],
    ['IPv4-mapped IPv6 private', {}, { 'evil.example': ['::ffff:192.168.1.1'] }],
  ])('refuses a redirect to a hostname resolving to %s', async (_label, v4, v6) => {
    const { resolver, resolve4, resolve6 } = resolverFor(v4, v6);
    nock('https://proxy.example')
      .get('/post')
      .reply(302, '', { Location: 'https://evil.example/secret' });
    const client = new OgClient({ resolver });

    const result = await client.fetch('https://proxy.example/post', 'test', 3000);

    expectUnsafeAddressRefusal(result);
    expect(resolve4.mock.calls.length + resolve6.mock.calls.length).toBeGreaterThan(0);
    expect(
      [...resolve4.mock.calls, ...resolve6.mock.calls].every(([h]) => h === 'evil.example'),
    ).toBe(true);
  });

  it('refuses an initial host that resolves to an internal address', async () => {
    const { resolver, resolve4 } = resolverFor({ 'proxy.example': ['10.1.2.3'] });
    const client = new OgClient({ resolver });

    const result = await client.fetch('https://proxy.example/post', 'test', 3000);

    expectUnsafeAddressRefusal(result);
    expect(resolve4).toHaveBeenCalledWith('proxy.example');
  });

  it('screens the JSON API path the same way', async () => {
    const { resolver, resolve4 } = resolverFor({ 'api.example': ['192.168.0.9'] });
    const client = new OgClient({ resolver });

    const result = await client.fetchJson('https://api.example/status/1', 'test', 3000);

    expectUnsafeAddressRefusal(result);
    expect(resolve4).toHaveBeenCalledWith('api.example');
  });

  it('still serves a host whose addresses are all public', async () => {
    // nock short-circuits before the socket, so the lookup is not reached;
    // this pins that the guard does not alter the happy path.
    nock('https://proxy.example')
      .get('/post')
      .reply(200, '<html><head><meta property="og:title" content="t"></head></html>', {
        'Content-Type': 'text/html',
      });
    const client = new OgClient({ resolver: resolverFor({}).resolver });

    const result = await client.fetch('https://proxy.example/post', 'test', 3000);

    expect(isOk(result)).toBe(true);
  });
});

describe('OgClient default resolver', () => {
  it('constructs without an injected resolver', () => {
    expect(() => new OgClient()).not.toThrow();
  });
});
