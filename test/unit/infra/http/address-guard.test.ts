/**
 * Unit tests for the address guard: the literal-host SSRF check and the
 * c-ares-backed `lookup` that the guarded dispatcher resolves names through.
 * The connect-time refusal is covered end to end by the HTTP client's
 * integration test and the OgClient rebinding contract test.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createBoundedLookup,
  isUnsafeRedirectHost,
  type AddressResolver,
} from '../../../../src/infra/http';

describe('isUnsafeRedirectHost (SSRF guard)', () => {
  it('blocks loopback / private / link-local / unspecified / CGNAT IPv4', () => {
    for (const host of [
      '127.0.0.1',
      '10.0.0.5',
      '192.168.1.1',
      '172.16.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1', // CGNAT (RFC 6598)
    ]) {
      expect(isUnsafeRedirectHost(host)).toBe(true);
    }
  });

  it('blocks non-canonical numeric IPv4 encodings (decimal / hex / octal / short)', () => {
    for (const host of ['2130706433', '0x7f000001', '010.0.0.1', '127.1']) {
      expect(isUnsafeRedirectHost(host)).toBe(true);
    }
  });

  it('blocks loopback / ULA / link-local IPv6 in any textual form', () => {
    for (const host of [
      '::1',
      '::',
      'fc00::1',
      'fd12::34',
      'fe80::1',
      '[::1]',
      'FE80::1',
      'fe80:0:0::1',
      '0:0:0:0:0:0:0:1', // expanded loopback
      'fe80::1%eth0', // zone id
    ]) {
      expect(isUnsafeRedirectHost(host)).toBe(true);
    }
  });

  it('blocks IPv4-mapped / -compatible IPv6 and NAT64 reaching an internal IPv4', () => {
    for (const host of [
      '::ffff:127.0.0.1',
      '::ffff:7f00:1', // hex form of ::ffff:127.0.0.1
      '::ffff:169.254.169.254',
      '[::ffff:169.254.169.254]',
      '::127.0.0.1', // IPv4-compatible
      '64:ff9b::7f00:1', // NAT64 -> 127.0.0.1
    ]) {
      expect(isUnsafeRedirectHost(host)).toBe(true);
    }
  });

  it('blocks internal hostnames', () => {
    for (const host of ['localhost', 'db.internal', 'service.local', 'foo.localhost']) {
      expect(isUnsafeRedirectHost(host)).toBe(true);
    }
  });

  it('blocks trailing-dot (FQDN root) forms that resolve identically', () => {
    for (const host of [
      'localhost.',
      'db.internal.',
      'service.local.',
      '127.0.0.1.',
      '169.254.169.254.',
    ]) {
      expect(isUnsafeRedirectHost(host)).toBe(true);
    }
  });

  it('allows public hostnames and public IPs (incl. a public IPv4-mapped IPv6)', () => {
    for (const host of [
      'kkclip.com',
      'fxtwitter.com',
      'example.com',
      '1.1.1.1',
      '8.8.8.8',
      '172.32.0.1', // just outside the 172.16/12 private block
      '::ffff:8.8.8.8', // public IPv4 mapped -> allowed
    ]) {
      expect(isUnsafeRedirectHost(host)).toBe(false);
    }
  });
});

describe('createBoundedLookup', () => {
  type LookupResult = {
    err: NodeJS.ErrnoException | null;
    address: string | { address: string; family: number }[];
    family: number | undefined;
  };

  const resolver = (impl: Partial<AddressResolver>): AddressResolver => ({
    resolve4: impl.resolve4 ?? vi.fn(async () => []),
    resolve6: impl.resolve6 ?? vi.fn(async () => []),
  });

  const lookup = (
    r: AddressResolver,
    options: Parameters<ReturnType<typeof createBoundedLookup>>[1],
  ): Promise<LookupResult> =>
    new Promise((resolve) => {
      createBoundedLookup(r)('proxy.example', options, (err, address, family) =>
        resolve({ err, address, family }),
      );
    });

  const timeout = (): Promise<never> =>
    Promise.reject(Object.assign(new Error('queryA ETIMEOUT proxy.example'), { code: 'ETIMEOUT' }));
  const noData = (): Promise<never> =>
    Promise.reject(
      Object.assign(new Error('queryAaaa ENODATA proxy.example'), { code: 'ENODATA' }),
    );

  it('returns the first address (IPv4 before IPv6) when the socket asks for one', async () => {
    const r = resolver({
      resolve4: vi.fn(async () => ['203.0.113.7']),
      resolve6: vi.fn(async () => ['2001:db8::7']),
    });
    const result = await lookup(r, { family: 0 });
    expect(result).toEqual({ err: null, address: '203.0.113.7', family: 4 });
  });

  it('returns every address of both families when the socket asks for all', async () => {
    const r = resolver({
      resolve4: vi.fn(async () => ['203.0.113.7', '203.0.113.8']),
      resolve6: vi.fn(async () => ['2001:db8::7']),
    });
    const result = await lookup(r, { family: 0, all: true });
    expect(result.err).toBeNull();
    expect(result.address).toEqual([
      { address: '203.0.113.7', family: 4 },
      { address: '203.0.113.8', family: 4 },
      { address: '2001:db8::7', family: 6 },
    ]);
  });

  it('queries only the requested family', async () => {
    const resolve4 = vi.fn(async () => ['203.0.113.7']);
    const resolve6 = vi.fn(async () => ['2001:db8::7']);
    const result = await lookup(resolver({ resolve4, resolve6 }), { family: 6 });
    expect(result).toEqual({ err: null, address: '2001:db8::7', family: 6 });
    expect(resolve4).not.toHaveBeenCalled();

    const v4 = await lookup(resolver({ resolve4, resolve6 }), { family: 'IPv4' });
    expect(v4.address).toBe('203.0.113.7');
  });

  it('still answers when one family fails and the other resolves', async () => {
    const r = resolver({ resolve4: vi.fn(async () => ['203.0.113.7']), resolve6: noData });
    const result = await lookup(r, { family: 0, all: true });
    expect(result.err).toBeNull();
    expect(result.address).toEqual([{ address: '203.0.113.7', family: 4 }]);
  });

  it("reports a dead name server as ETIMEOUT, ahead of the other family's failure", async () => {
    const r = resolver({ resolve4: noData, resolve6: timeout });
    const result = await lookup(r, { family: 0 });
    expect(result.err?.code).toBe('ETIMEOUT');
  });

  it('reports an empty answer as ENOTFOUND', async () => {
    const r = resolver({ resolve4: vi.fn(async () => []), resolve6: vi.fn(async () => []) });
    const result = await lookup(r, { family: 0 });
    expect(result.err?.code).toBe('ENOTFOUND');
    expect(result.err?.message).toContain('proxy.example');
  });

  it('wraps a non-Error rejection as ENOTFOUND rather than passing it through', async () => {
    const r = resolver({
      resolve4: vi.fn(async () => Promise.reject('string reason')),
      resolve6: vi.fn(async () => Promise.reject('string reason')),
    });
    const result = await lookup(r, { family: 0 });
    expect(result.err).toBeInstanceOf(Error);
    expect(result.err?.code).toBe('ENOTFOUND');
  });
});
