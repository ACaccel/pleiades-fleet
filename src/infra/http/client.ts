/**
 * The one outbound HTTP client: Node's built-in `fetch` (undici) behind a
 * small bounded API — {@link fetchJson}, {@link fetchText},
 * {@link fetchBuffer} and {@link fetchStream}.
 *
 * Every request is bounded the same way:
 *   - One total deadline (`timeoutMs`, default 10 s) from the first byte sent
 *     to the last byte read, so a server that trickles its body cannot hold
 *     the caller open. A caller's own `signal` aborts it too.
 *   - A byte cap (`maxBytes`, default 8 MiB) checked against `Content-Length`
 *     and again while the body streams.
 *   - Redirects are followed by hand, at most `maxRedirects` (default 3), only
 *     to `http(s)`, and each hop is offered to `onRedirect` first, which may
 *     throw to refuse it. A cross-origin hop drops credential headers.
 *   - A non-accepted status (default: any but 2xx) fails with the body
 *     discarded.
 *
 * Every failure is an {@link HttpError} whose `code` says what went wrong
 * (`ETIMEDOUT`, `ERR_HTTP_STATUS`, an errno such as `ECONNREFUSED`, ...) and
 * whose `status` carries the HTTP status when a response arrived, so the
 * adapters' error translators can classify it without knowing this module.
 *
 * Requests whose host or redirect targets come from upstream data pass a
 * dispatcher from `createPublicDispatcher`, which refuses internal addresses
 * at connect time.
 */
import { Readable } from 'node:stream';

import type { Dispatcher } from 'undici';

/** Total deadline when the caller sets none; above public APIs' tail latency. */
const DEFAULT_TIMEOUT_MS = 10_000;
/** Body cap when the caller sets none; nothing rendered into Discord is larger. */
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
/** Redirect hops followed when the caller sets none. */
const DEFAULT_MAX_REDIRECTS = 3;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** Headers that must not follow a redirect to another origin. */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
]);

/**
 * A failed request. `code` is `ETIMEDOUT`, `ERR_CANCELED`, `ERR_HTTP_STATUS`,
 * `ERR_BODY_TOO_LARGE`, `ERR_TOO_MANY_REDIRECTS`, `ERR_REDIRECT_REFUSED`,
 * `ERR_NETWORK` or the transport errno undici reported (`ECONNRESET`, a DNS
 * `ENOTFOUND`, ...); `status` is set whenever a response arrived. The message
 * names the host and path but never the query, which may carry a key.
 */
export class HttpError extends Error {
  public override readonly name = 'HttpError';
  public readonly code: string;
  public readonly status: number | undefined;

  public constructor(
    message: string,
    init: { readonly code: string; readonly status?: number; readonly cause?: unknown },
  ) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.code = init.code;
    this.status = init.status;
  }
}

export interface HttpRequestOptions {
  readonly method?: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  /** Query parameters appended to the URL. */
  readonly query?: Readonly<Record<string, string | number>>;
  /** Request body, serialised as JSON with a JSON `Content-Type`. */
  readonly json?: unknown;
  /** Total deadline in milliseconds, covering the body read. */
  readonly timeoutMs?: number;
  /** Largest body accepted, in bytes. */
  readonly maxBytes?: number;
  /** Redirect hops followed before the request fails. `0` follows none. */
  readonly maxRedirects?: number;
  /** Aborts the request, and the body read, when it fires. */
  readonly signal?: AbortSignal;
  /** undici dispatcher, e.g. the address guard from `createPublicDispatcher`. */
  readonly dispatcher?: Dispatcher;
  /** Statuses that count as success. Default: 2xx. */
  readonly acceptStatus?: (status: number) => boolean;
  /** Called with each redirect target before it is followed; throw to refuse. */
  readonly onRedirect?: (target: URL) => void;
}

export interface HttpResponse<T> {
  readonly status: number;
  readonly headers: Headers;
  /** URL the response was served from, after any redirects. */
  readonly url: string;
  readonly body: T;
}

/** `host/path` of a URL: enough to identify a request in a log, never its query. */
const describeUrl = (url: URL): string => `${url.host}${url.pathname}`;

const isTimeout = (reason: unknown): boolean =>
  reason instanceof Error && reason.name === 'TimeoutError';

/** Request state shared by the send and body-read phases. */
interface Exchange {
  readonly deadline: AbortSignal;
  readonly caller: AbortSignal | undefined;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  url: URL;
}

/** Map anything a request or body read threw onto an {@link HttpError}. */
const toHttpError = (exchange: Exchange, error: unknown): HttpError => {
  if (error instanceof HttpError) return error;
  const target = describeUrl(exchange.url);
  if (exchange.deadline.aborted) {
    return new HttpError(`${target} timed out after ${String(exchange.timeoutMs)} ms`, {
      code: 'ETIMEDOUT',
      cause: error,
    });
  }
  if (exchange.caller?.aborted === true) {
    const reason: unknown = exchange.caller.reason;
    return isTimeout(reason)
      ? new HttpError(`${target} timed out`, { code: 'ETIMEDOUT', cause: reason })
      : new HttpError(`${target} was canceled`, { code: 'ERR_CANCELED', cause: reason });
  }
  // undici wraps transport failures as `TypeError('fetch failed')` with the
  // real error (an errno, a refused lookup) as its cause.
  const cause: unknown =
    error instanceof TypeError && error.cause !== undefined ? error.cause : error;
  const code = (cause as { code?: unknown } | null)?.code;
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new HttpError(`${target} failed: ${detail}`, {
    code: typeof code === 'string' ? code : 'ERR_NETWORK',
    cause,
  });
};

const tooLarge = (exchange: Exchange): HttpError =>
  new HttpError(`${describeUrl(exchange.url)} body exceeds ${String(exchange.maxBytes)} bytes`, {
    code: 'ERR_BODY_TOO_LARGE',
  });

/** Release a response whose body will not be read, so its socket is freed. */
const discard = (response: Response): void => {
  response.body?.cancel().catch(() => undefined);
};

const buildUrl = (input: string, query: HttpRequestOptions['query']): URL => {
  const url = new URL(input);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value));
  return url;
};

const withoutHeaders = (
  headers: Readonly<Record<string, string>>,
  drop: (name: string) => boolean,
): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !drop(name.toLowerCase())));

/** Validate a redirect target and work out the request that follows it. */
const nextHop = (
  exchange: Exchange,
  response: Response,
  location: string,
  hop: number,
  maxRedirects: number,
  onRedirect: HttpRequestOptions['onRedirect'],
): URL => {
  const from = describeUrl(exchange.url);
  const status = response.status;
  if (hop >= maxRedirects) {
    throw new HttpError(`${from} redirected too many times`, {
      code: 'ERR_TOO_MANY_REDIRECTS',
      status,
    });
  }
  const target = new URL(location, exchange.url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new HttpError(`${from} redirected to ${target.protocol}`, {
      code: 'ERR_REDIRECT_REFUSED',
      status,
    });
  }
  try {
    onRedirect?.(target);
  } catch (cause: unknown) {
    throw new HttpError(`${from} redirect refused`, {
      code: 'ERR_REDIRECT_REFUSED',
      status,
      cause,
    });
  }
  return target;
};

/**
 * Send the request, following redirects by hand, and return the accepted
 * response with its body unread.
 */
const send = async (
  input: string,
  options: HttpRequestOptions,
): Promise<{ exchange: Exchange; response: Response }> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = AbortSignal.timeout(timeoutMs);
  const caller = options.signal;
  const exchange: Exchange = {
    deadline,
    caller,
    signal: caller === undefined ? deadline : AbortSignal.any([deadline, caller]),
    timeoutMs,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    url: buildUrl(input, options.query),
  };
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const accept =
    options.acceptStatus ?? ((status: number): boolean => status >= 200 && status < 300);
  let method = options.method ?? 'GET';
  let headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.json !== undefined) {
    body = JSON.stringify(options.json);
    headers = { 'Content-Type': 'application/json', ...headers };
  }

  try {
    for (let hop = 0; ; hop += 1) {
      // Node's fetch takes an undici `dispatcher`, which the DOM `RequestInit`
      // type does not declare.
      const init: RequestInit & { dispatcher?: Dispatcher } = {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: exchange.signal,
        ...(options.dispatcher === undefined ? {} : { dispatcher: options.dispatcher }),
      };
      const response = await fetch(exchange.url, init);
      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location !== null) {
        discard(response);
        const target = nextHop(exchange, response, location, hop, maxRedirects, options.onRedirect);
        // Fetch semantics: a 303, or a 301/302 answering a POST, continues as a GET.
        if (
          response.status === 303 ||
          (method === 'POST' && response.status !== 307 && response.status !== 308)
        ) {
          method = 'GET';
          body = undefined;
          headers = withoutHeaders(headers, (name) => name === 'content-type');
        }
        if (target.origin !== exchange.url.origin) {
          headers = withoutHeaders(headers, (name) => CREDENTIAL_HEADERS.has(name));
        }
        exchange.url = target;
        continue;
      }
      if (!accept(response.status)) {
        discard(response);
        throw new HttpError(
          `${describeUrl(exchange.url)} answered HTTP ${String(response.status)}`,
          { code: 'ERR_HTTP_STATUS', status: response.status },
        );
      }
      const length = Number(response.headers.get('content-length') ?? Number.NaN);
      if (Number.isFinite(length) && length > exchange.maxBytes) {
        discard(response);
        throw tooLarge(exchange);
      }
      return { exchange, response };
    }
  } catch (error: unknown) {
    throw toHttpError(exchange, error);
  }
};

/** Read the whole body under the byte cap. */
const readBytes = async (exchange: Exchange, response: Response): Promise<Buffer> => {
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      total += value.byteLength;
      if (total > exchange.maxBytes) throw tooLarge(exchange);
      chunks.push(value);
    }
  } catch (error: unknown) {
    reader.cancel().catch(() => undefined);
    throw toHttpError(exchange, error);
  }
};

const respond = <T>(exchange: Exchange, response: Response, body: T): HttpResponse<T> => ({
  status: response.status,
  headers: response.headers,
  url: exchange.url.href,
  body,
});

/** Request `url` and return the body as bytes. */
export const fetchBuffer = async (
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse<Buffer>> => {
  const { exchange, response } = await send(url, options);
  return respond(exchange, response, await readBytes(exchange, response));
};

/** Request `url` and return the body decoded as UTF-8. */
export const fetchText = async (
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse<string>> => {
  const { exchange, response } = await send(url, options);
  return respond(exchange, response, (await readBytes(exchange, response)).toString('utf8'));
};

/**
 * Request `url` and return the body parsed as JSON, unvalidated: the caller
 * owns the schema. An empty body (a 204) is `undefined`; a body that is not
 * JSON is returned as its text, so the caller's schema reports it as an
 * invalid response rather than a transport failure.
 */
export const fetchJson = async (
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse<unknown>> => {
  const text = await fetchText(url, {
    ...options,
    headers: { Accept: 'application/json', ...options.headers },
  });
  if (text.body.length === 0) return { ...text, body: undefined };
  try {
    return { ...text, body: JSON.parse(text.body) as unknown };
  } catch {
    return text;
  }
};

/**
 * Request `url` and return the body as a Node stream, for callers that read
 * only part of it or pipe it to disk. The deadline and byte cap keep applying
 * while it is read; a read failure surfaces as the stream's `error`, mapped
 * to {@link HttpError}. Destroy the stream to abandon the rest of the body.
 */
export const fetchStream = async (
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse<Readable>> => {
  const { exchange, response } = await send(url, options);
  const reader = response.body?.getReader();
  let total = 0;
  const stream = new Readable({
    read(): void {
      if (reader === undefined) {
        this.push(null);
        return;
      }
      reader.read().then(
        ({ done, value }) => {
          if (done) {
            this.push(null);
            return;
          }
          total += value.byteLength;
          if (total > exchange.maxBytes) {
            this.destroy(tooLarge(exchange));
            return;
          }
          this.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        },
        (error: unknown) => this.destroy(toHttpError(exchange, error)),
      );
    },
    destroy(error, callback): void {
      reader?.cancel().catch(() => undefined);
      callback(error);
    },
  });
  return respond(exchange, response, stream);
};
