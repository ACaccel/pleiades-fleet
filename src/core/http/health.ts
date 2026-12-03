/**
 * Liveness for supervisors: `GET /healthz` on loopback.
 *
 * LCM's units run without a systemd watchdog, so a probe asks the process
 * instead. It answers 200 while the event loop keeps up and the Discord
 * gateway stays connected (short reconnects are tolerated) and 503 otherwise;
 * a stuck event loop cannot answer at all, which the probe's timeout catches.
 * Requests that arrive through a proxy (`tailscale serve` adds forwarding
 * headers) are passed on as if the route did not exist, so the endpoint never
 * leaves the host.
 */
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import { monitorEventLoopDelay, type ELDHistogram } from 'node:perf_hooks';

/** Why a probe failed: still starting, gateway disconnected, or a recent event-loop stall. */
type HealthIssue = 'starting' | 'gateway' | 'event-loop';

interface HealthReport {
  readonly healthy: boolean;
  /** Empty when healthy. */
  readonly issues: readonly HealthIssue[];
}

/** Anything that can answer a probe. */
export interface HealthProbe {
  report(): HealthReport;
}

export interface HealthMonitorOptions {
  /** Whether every gateway shard is connected right now. */
  readonly gatewayConnected: () => boolean;
  /** How long the gateway may stay disconnected before the bot reports unhealthy. */
  readonly gatewayGraceMs?: number;
  /** Longest event-loop stall since the previous probe that still counts as healthy. */
  readonly maxEventLoopDelayMs?: number;
  readonly now?: () => number;
}

const DEFAULT_GATEWAY_GRACE_MS = 120_000;
const DEFAULT_MAX_EVENT_LOOP_DELAY_MS = 5_000;

/** Tracks startup, gateway and event-loop health between probes. */
export class HealthMonitor implements HealthProbe {
  private ready = false;
  private disconnectedSince: number | undefined;
  private histogram: ELDHistogram | undefined;
  private readonly now: () => number;

  public constructor(private readonly options: HealthMonitorOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Start sampling the event loop; probes before this report a stall-free loop. */
  public start(): void {
    if (this.histogram !== undefined) return;
    this.histogram = monitorEventLoopDelay({ resolution: 20 });
    this.histogram.enable();
  }

  /** Startup finished; until then every probe reports `starting`. */
  public markReady(): void {
    this.ready = true;
  }

  public report(): HealthReport {
    const issues: HealthIssue[] = [];
    if (!this.ready) issues.push('starting');
    const now = this.now();
    if (this.options.gatewayConnected()) {
      this.disconnectedSince = undefined;
    } else {
      this.disconnectedSince ??= now;
      if (now - this.disconnectedSince >= (this.options.gatewayGraceMs ?? DEFAULT_GATEWAY_GRACE_MS))
        issues.push('gateway');
    }
    if (this.histogram !== undefined) {
      // Nanoseconds; `max` covers the time since the previous probe.
      const stallMs = this.histogram.max / 1e6;
      this.histogram.reset();
      if (stallMs > (this.options.maxEventLoopDelayMs ?? DEFAULT_MAX_EVENT_LOOP_DELAY_MS))
        issues.push('event-loop');
    }
    return { healthy: issues.length === 0, issues };
  }

  public stop(): void {
    this.histogram?.disable();
    this.histogram = undefined;
  }
}

const proxied = (request: IncomingMessage): boolean =>
  Object.keys(request.headers).some(
    (name) =>
      name === 'forwarded' || name.startsWith('x-forwarded-') || name.startsWith('tailscale-'),
  );

/**
 * Answer `GET /healthz` from `probe` and hand every other request to `next`
 * (an API's own listener); without `next` other requests get 404.
 */
export const withHealthRoute =
  (probe: HealthProbe, next?: RequestListener): RequestListener =>
  (request, response) => {
    if (request.url?.split('?')[0] !== '/healthz' || proxied(request)) {
      if (next !== undefined) {
        next(request, response);
        return;
      }
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const report = probe.report();
    response
      .writeHead(report.healthy ? 200 : 503, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      })
      .end(
        request.method === 'HEAD'
          ? undefined
          : JSON.stringify({ status: report.healthy ? 'ok' : 'unhealthy', issues: report.issues }),
      );
  };

/** Start a server on `host:port` that serves only `/healthz`; resolves once it listens. */
export const listenHealth = (
  probe: HealthProbe,
  port: number,
  host = '127.0.0.1',
): Promise<Server> =>
  new Promise((resolve, reject) => {
    const server = createServer(withHealthRoute(probe));
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
