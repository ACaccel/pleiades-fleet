/**
 * Vitest setup file shared by every project: refuses outbound TCP
 * connections to anything but the local machine, so a test that forgets
 * to mock its HTTP client fails loudly instead of depending on the
 * network (and passing or failing with the weather).
 *
 * The guard sits on `net.Socket.prototype.connect`, the single point
 * every stack reaches: Node's `http`/`https`, the built-in `fetch`
 * (undici), `undici.request`, `tls.connect` and database drivers. A
 * `nock` or `MockAgent` guard would each cover one stack only, and the
 * suites that call `nock.enableNetConnect()` in teardown would silently
 * lift it.
 *
 * The decision is made on the resolved address, not the host name: nock
 * claims a connection by resolving every name to loopback and answering
 * from its stubs, while an unmocked request resolves to a real address.
 * IP literals are checked directly; names have their `lookup` wrapped.
 *
 * Loopback stays open because `mongodb-memory-server` and the local HTTP
 * servers of the integration suites need it. Unix socket paths are local
 * by definition.
 */
import dns from 'node:dns';
import net from 'node:net';

const GUARDED = Symbol.for('pleiades.test.networkGuard');

const LOOPBACK_ADDRESS = /^(127(\.\d{1,3}){3}|::1|::ffff:127(\.\d{1,3}){3})$/i;

type Connect = (...args: unknown[]) => net.Socket;
type LookupCallback = (error: Error | null, address?: unknown, family?: number) => void;
type Lookup = (hostname: string, options: unknown, callback: LookupCallback) => void;

interface ConnectOptions {
  host?: string;
  path?: string;
  port?: number | string;
  lookup?: Lookup;
}

const blockedError = (target: string): Error =>
  Object.assign(
    new Error(
      `Outbound connection to "${target}" blocked in tests: mock the HTTP client, or use a loopback server.`,
    ),
    { code: 'ERR_TEST_NETWORK_BLOCKED' },
  );

/** Fails a lookup whose answer leaves the machine; passes everything else on. */
const guardLookup =
  (inner: Lookup): Lookup =>
  (hostname, options, callback) => {
    inner(hostname, options, (error, address, family) => {
      if (error !== null) return callback(error, address, family);
      const resolved = Array.isArray(address)
        ? address.map((entry: { address: string }) => entry.address)
        : [address];
      const outside = resolved.find((a) => typeof a === 'string' && !LOOPBACK_ADDRESS.test(a));
      if (outside !== undefined) return callback(blockedError(`${hostname} (${String(outside)})`));
      return callback(null, address, family);
    });
  };

/**
 * Splits the argument shapes `Socket.connect` accepts — `(options)`,
 * `(port, host?, callback?)`, `(path)` and the pre-normalised
 * `[options, callback]` array that `net.connect` and `tls.connect` pass
 * on — into the options and a function that rebuilds the arguments with
 * a different `lookup`. `undefined` means a unix socket path.
 */
const readTarget = (
  args: unknown[],
): { options: ConnectOptions; withLookup: (lookup: Lookup) => unknown[] } | undefined => {
  const first = args[0];
  if (Array.isArray(first)) {
    // Node built this options object itself, and the array carries an
    // internal marker that a copy would lose, so patch it in place.
    const options = first[0] as ConnectOptions;
    if (typeof options.path === 'string' && options.port === undefined) return undefined;
    return {
      options,
      withLookup: (lookup) => {
        options.lookup = lookup;
        return args;
      },
    };
  }
  if (typeof first === 'string') return undefined;
  if (typeof first === 'number') {
    const callback = args.find((arg) => typeof arg === 'function');
    const options: ConnectOptions = {
      port: first,
      host: typeof args[1] === 'string' ? args[1] : undefined,
    };
    return { options, withLookup: (lookup) => [{ ...options, lookup }, callback] };
  }
  const options = (first ?? {}) as ConnectOptions;
  if (typeof options.path === 'string' && options.port === undefined) return undefined;
  return { options, withLookup: (lookup) => [{ ...options, lookup }, ...args.slice(1)] };
};

const socketProto = net.Socket.prototype as unknown as {
  connect: Connect & { [GUARDED]?: true };
};

if (socketProto.connect[GUARDED] === undefined) {
  const connect = socketProto.connect;
  const guarded = function (this: net.Socket, ...args: unknown[]): net.Socket {
    const target = readTarget(args);
    if (target === undefined) return connect.apply(this, args);

    const host = target.options.host ?? 'localhost';
    if (net.isIP(host) !== 0) {
      if (LOOPBACK_ADDRESS.test(host)) return connect.apply(this, args);
      // Reported on the socket, not thrown, so each client sees an
      // ordinary connect failure once its listeners are attached.
      process.nextTick(() => this.destroy(blockedError(host)));
      return this;
    }

    const inner = target.options.lookup ?? (dns.lookup as unknown as Lookup);
    return connect.apply(this, target.withLookup(guardLookup(inner)));
  } as Connect;
  (guarded as Connect & { [GUARDED]?: true })[GUARDED] = true;
  socketProto.connect = guarded;
}
