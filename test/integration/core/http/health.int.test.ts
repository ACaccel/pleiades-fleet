import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { HealthMonitor, listenHealth, withHealthRoute } from '../../../../src/core/http';

let server: Server | undefined;
afterEach(async () => {
  await new Promise((resolve) =>
    server === undefined ? resolve(undefined) : server.close(resolve),
  );
  server = undefined;
});

const base = (listening: Server): string =>
  `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;

describe('HealthMonitor', () => {
  it('reports starting until ready, then healthy while the gateway is connected', () => {
    const monitor = new HealthMonitor({ gatewayConnected: () => true });
    expect(monitor.report()).toEqual({ healthy: false, issues: ['starting'] });
    monitor.markReady();
    expect(monitor.report()).toEqual({ healthy: true, issues: [] });
  });

  it('tolerates a gateway reconnect shorter than the grace period', () => {
    let now = 0;
    let connected = false;
    const monitor = new HealthMonitor({
      gatewayConnected: () => connected,
      gatewayGraceMs: 1000,
      now: () => now,
    });
    monitor.markReady();
    expect(monitor.report().healthy).toBe(true);
    now = 999;
    expect(monitor.report().healthy).toBe(true);
    now = 1000;
    expect(monitor.report()).toEqual({ healthy: false, issues: ['gateway'] });
    connected = true;
    expect(monitor.report().healthy).toBe(true);
    connected = false;
    now = 1500;
    expect(monitor.report().healthy).toBe(true);
  });

  it('reports an event-loop stall since the previous probe once', () => {
    const monitor = new HealthMonitor({ gatewayConnected: () => true, maxEventLoopDelayMs: 50 });
    monitor.markReady();
    monitor.start();
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        const until = Date.now() + 200;
        while (Date.now() < until) {
          // Block the event loop the way a stuck handler would.
        }
        setTimeout(() => {
          expect(monitor.report().issues).toEqual(['event-loop']);
          expect(monitor.report().healthy).toBe(true);
          monitor.stop();
          resolve();
        }, 50);
      }, 50);
    });
  });
});

describe('/healthz', () => {
  it('answers 200 or 503 with the issues and no body for HEAD', async () => {
    const report = vi.fn(() => ({ healthy: true, issues: [] as const }));
    server = await listenHealth({ report }, 0);
    const ok = await fetch(`${base(server)}/healthz?probe=1`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({ status: 'ok', issues: [] });

    report.mockReturnValue({ healthy: false, issues: ['starting'] } as never);
    const starting = await fetch(`${base(server)}/healthz`);
    expect(starting.status).toBe(503);
    expect(await starting.json()).toEqual({ status: 'unhealthy', issues: ['starting'] });

    const head = await fetch(`${base(server)}/healthz`, { method: 'HEAD' });
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');
  });

  it('refuses other methods and paths, and proxied requests', async () => {
    const report = vi.fn(() => ({ healthy: true, issues: [] }));
    server = await listenHealth({ report }, 0);
    const post = await fetch(`${base(server)}/healthz`, { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
    expect((await fetch(`${base(server)}/other`)).status).toBe(404);
    for (const header of ['x-forwarded-for', 'forwarded', 'tailscale-user-login']) {
      expect((await fetch(`${base(server)}/healthz`, { headers: { [header]: 'x' } })).status).toBe(
        404,
      );
    }
    expect(report).not.toHaveBeenCalled();
  });

  it('hands every other request to the wrapped listener', () => {
    const next = vi.fn();
    const route = withHealthRoute({ report: vi.fn() }, next);
    const request = { url: '/alerts', method: 'POST', headers: {} };
    route(request as never, {} as never);
    expect(next).toHaveBeenCalledWith(request, {});
  });

  it('rejects when the port is taken', async () => {
    server = await listenHealth({ report: vi.fn() }, 0);
    await expect(
      listenHealth({ report: vi.fn() }, (server.address() as AddressInfo).port),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});
