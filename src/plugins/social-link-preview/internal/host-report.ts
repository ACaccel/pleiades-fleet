/**
 * Writes the embed-proxy statistics to the log at every full hour and at
 * shutdown.
 *
 * The operator digest reads these lines from the log tree and sums them, so
 * the headline and the field names are a contract with
 * `application/ops-digest/log-health.ts`. A line is written after the probes
 * it counts, so it carries `since`, the start of its interval, and the digest
 * files it under that time. Reporting on the hour keeps an interval inside
 * one day, so the line written just after midnight belongs to the day before.
 * A source without traffic in the interval writes nothing.
 */
import type { Logger } from '../../../core/logger';
import type { HostStats } from '../../../infra/link-preview';

/** The line the operator digest looks for. */
const PROXY_HOST_REPORT = 'social-link-preview: proxy host report';

const HOUR_MS = 60 * 60 * 1000;

export class HostReporter {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private since: number;

  public constructor(
    private readonly stats: HostStats,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.since = now();
  }

  public start(): void {
    if (this.timer !== undefined) return;
    this.since = this.now();
    this.schedule();
  }

  /** Stop the timer and write what has accumulated since the last report. */
  public stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.flush();
  }

  private schedule(): void {
    this.timer = setTimeout(
      () => {
        this.flush();
        this.schedule();
      },
      HOUR_MS - (this.now() % HOUR_MS),
    );
    // Reporting must never hold the process open.
    this.timer.unref();
  }

  private flush(): void {
    const since = new Date(this.since).toISOString();
    this.since = this.now();
    for (const report of this.stats.drain()) {
      this.logger.info(
        { provider: report.provider, since, hosts: report.hosts },
        PROXY_HOST_REPORT,
      );
    }
  }
}
