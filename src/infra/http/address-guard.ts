/**
 * Address screening for outbound HTTP to hosts that come from upstream data
 * (link-preview proxies, gallery image CDNs, video URLs): a literal-host check
 * ({@link isUnsafeRedirectHost}) and an undici dispatcher whose sockets
 * resolve names through a bounded c-ares lookup that refuses private,
 * loopback, link-local and other internal addresses
 * ({@link createPublicDispatcher}).
 *
 * The check runs on the addresses the socket actually connects to, so it
 * covers the initial host and every redirect hop the shared client follows,
 * including a public name that resolves to an internal address (DNS
 * rebinding). DNS is bounded separately because Node's `dns.lookup` blocks a
 * libuv threadpool thread for tens of seconds on a dead host's silent name
 * servers, and a few such probes stall every other lookup in the process.
 */
import { promises as dnsPromises, type LookupAddress, type LookupOptions } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';

import { Agent, type Dispatcher } from 'undici';

/**
 * First-attempt timeout of a DNS query. Short because the hosts in play are
 * public, well-provisioned names: an answer that takes longer is almost
 * always a dead name server. c-ares doubles the wait on the retry, so a
 * silent name server costs about three seconds in total — inside the
 * callers' request deadlines, which would otherwise absorb the whole wait
 * and report it as a generic timeout.
 */
const DNS_TIMEOUT_MS = 1000;
/** Query attempts per name server, so one dropped UDP packet is not a miss. */
const DNS_TRIES = 2;

/** Hostnames that must never be reached via a redirect (internal-only TLDs / aliases). */
const UNSAFE_HOST_SUFFIXES = ['.localhost', '.internal', '.local'] as const;

/** A label that a legacy URL parser would resolve to a numeric IPv4 (decimal/octal/hex). */
const isNumericIpLabel = (label: string): boolean => /^(0x[0-9a-f]+|\d+)$/i.test(label);

/** Refuse non-routable / internal IPv4 ranges (and the cloud metadata address). */
const isUnsafeIpv4 = (host: string): boolean => {
  const [a, b] = host.split('.').map((part) => Number.parseInt(part, 10));
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127) return true; // unspecified / private / loopback
  if (a === 169 && b === 254) return true; // link-local (incl. metadata 169.254.169.254)
  if (a === 192 && b === 168) return true; // private
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (RFC 6598)
  return false;
};

/**
 * Expand a validated IPv6 literal into its 8 hextets, handling `::`
 * compression and a trailing embedded IPv4 (`::ffff:1.2.3.4`). Returns null
 * if malformed. Form-independent (works on compressed / expanded / dotted),
 * so it does not rely on the caller's URL parser normalizing the address.
 */
const ipv6Hextets = (addr: string): number[] | null => {
  let s = addr;
  const dot = s.indexOf('.');
  if (dot !== -1) {
    // Fold a trailing embedded IPv4 into two hex groups.
    const colon = s.lastIndexOf(':', dot);
    if (colon === -1) return null;
    const v4 = s
      .slice(colon + 1)
      .split('.')
      .map((p) => Number(p));
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    s = `${s.slice(0, colon)}:${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((g) => Number.parseInt(g, 16));
  const head = toGroups(halves[0] ?? '');
  const groups =
    halves.length === 2
      ? (() => {
          const tail = toGroups(halves[1] ?? '');
          const missing = 8 - head.length - tail.length;
          return missing < 0 ? null : [...head, ...Array<number>(missing).fill(0), ...tail];
        })()
      : head;
  if (
    groups === null ||
    groups.length !== 8 ||
    groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff)
  ) {
    return null;
  }
  return groups;
};

/** Refuse non-routable / internal IPv6 (and IPv4-mapped/compatible/NAT64 forms). */
const isUnsafeIpv6 = (addr: string): boolean => {
  const h = ipv6Hextets(addr);
  if (h === null) return true; // unparseable -> refuse
  if (h.slice(0, 7).every((g) => g === 0) && (h[7] === 0 || h[7] === 1)) return true; // :: , ::1
  // IPv4-mapped (::ffff:0:0/96) or -compatible (::/96): the embedded IPv4 is
  // what the kernel actually reaches, so apply the IPv4 policy to it.
  if (h.slice(0, 5).every((g) => g === 0) && (h[5] === 0xffff || h[5] === 0)) {
    return isUnsafeIpv4(`${h[6]! >> 8}.${h[6]! & 0xff}.${h[7]! >> 8}.${h[7]! & 0xff}`);
  }
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if (h[0] === 0x0064 && h[1] === 0xff9b) return true; // 64:ff9b::/96 NAT64
  return false;
};

/**
 * True when a host must be refused (SSRF guard). Blocks
 * loopback / private / link-local / unspecified / CGNAT IP literals (IPv4,
 * IPv6, and IPv4-mapped IPv6), internal-only hostnames, and non-canonical
 * numeric IPv4 encodings. Public hostnames and public IPs pass.
 *
 * Note: this screens the literal host only. A public hostname that
 * *resolves* to a private IP (DNS rebinding) is refused at connect time by
 * {@link createPublicAddressLookup}, which {@link createPublicDispatcher} uses.
 */
export const isUnsafeRedirectHost = (hostname: string): boolean => {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '') // strip IPv6 brackets
    .replace(/%.*$/, '') // strip IPv6 zone id
    .replace(/\.+$/, ''); // strip the DNS root label(s): `localhost.` resolves like `localhost`
  if (host === 'localhost' || host === '') return true;
  if (UNSAFE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;

  const family = isIP(host);
  if (family === 4) return isUnsafeIpv4(host);
  if (family === 6) return isUnsafeIpv6(host);
  // family === 0: not a canonical IP literal. Refuse non-canonical numeric
  // IPv4 encodings (e.g. `2130706433`, `0x7f000001`, `010.0.0.1`, `127.1`)
  // that a legacy URL parser would resolve to an IP but `net.isIP` rejects.
  if (host.split('.').every(isNumericIpLabel)) return true;
  return false; // a public hostname
};

/**
 * The slice of a `dns.promises.Resolver` the bounded lookup relies on —
 * the plain-address overloads only, so a test can supply a fake without
 * reproducing the resolver's TTL-record overloads.
 */
export interface AddressResolver {
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
}

/** Whether a `dns.lookup` family option asks for records of `target`. */
const wantsFamily = (family: LookupOptions['family'], target: 4 | 6): boolean =>
  family === undefined ||
  family === 0 ||
  family === target ||
  family === (target === 4 ? 'IPv4' : 'IPv6');

/**
 * The error a failed lookup reports. A timeout wins over any other reason
 * because it is the actionable one (a dead name server) and it maps to
 * `LINK_PREVIEW_TIMEOUT`; a non-`Error` rejection or an empty answer is
 * reported as `ENOTFOUND`, the code `getaddrinfo` would have used.
 */
const lookupFailure = (
  outcomes: readonly PromiseSettledResult<unknown>[],
  hostname: string,
): NodeJS.ErrnoException => {
  const reasons = outcomes.flatMap((o) => (o.status === 'rejected' ? [o.reason as unknown] : []));
  const errors = reasons.filter((r): r is NodeJS.ErrnoException => r instanceof Error);
  const timeout = errors.find((e) => e.code === 'ETIMEOUT');
  const chosen = timeout ?? errors[0];
  if (chosen !== undefined) return chosen;
  return Object.assign(new Error(`no address for "${hostname}"`), {
    code: 'ENOTFOUND',
    hostname,
  });
};

/**
 * A `net.connect`-compatible `lookup` that resolves through `resolver`
 * (c-ares: asynchronous, per-query timeout, no threadpool) instead of
 * `getaddrinfo`. Honours the `family` filter and the `all` flag the socket
 * layer passes (Node's happy-eyeballs path asks for `all` and both
 * families). `/etc/hosts` is not consulted, which is fine for the public
 * hosts the guarded callers reach.
 */
export const createBoundedLookup =
  (resolver: AddressResolver): LookupFunction =>
  (hostname, options, callback) => {
    const query = async (target: 4 | 6): Promise<LookupAddress[]> => {
      if (!wantsFamily(options.family, target)) return [];
      const records =
        target === 4 ? await resolver.resolve4(hostname) : await resolver.resolve6(hostname);
      return records.map((address) => ({ address, family: target }));
    };
    void Promise.allSettled([query(4), query(6)]).then((outcomes) => {
      const addresses = outcomes.flatMap((o) => (o.status === 'fulfilled' ? o.value : []));
      const first = addresses[0];
      if (first === undefined) {
        callback(lookupFailure(outcomes, hostname), []);
      } else if (options.all === true) {
        callback(null, addresses);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };

/**
 * {@link createBoundedLookup} that refuses a name when any resolved address of
 * a family is private, loopback, link-local, unique-local or otherwise
 * internal. The check runs on the addresses the socket will actually use, so
 * it covers the initial host and every redirect hop, including a public name
 * that resolves to an internal address.
 */
export const createPublicAddressLookup = (resolver: AddressResolver): LookupFunction => {
  const check = (addresses: string[]): string[] => {
    if (addresses.some(isUnsafeRedirectHost)) throw new Error('Unsafe address');
    return addresses;
  };
  return createBoundedLookup({
    resolve4: async (hostname) => check(await resolver.resolve4(hostname)),
    resolve6: async (hostname) => check(await resolver.resolve6(hostname)),
  });
};

/**
 * An undici dispatcher whose sockets resolve names through
 * {@link createPublicAddressLookup}. Pass it as the shared client's
 * `dispatcher` for any request whose host, or any redirect hop, comes from
 * upstream data. `resolver` is injectable for tests; the default is a c-ares
 * resolver with bounded timeouts.
 */
export const createPublicDispatcher = (resolver?: AddressResolver): Dispatcher =>
  new Agent({
    connect: {
      lookup: createPublicAddressLookup(
        resolver ?? new dnsPromises.Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES }),
      ),
    },
  });
