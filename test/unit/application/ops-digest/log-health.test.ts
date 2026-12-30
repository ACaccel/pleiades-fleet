/**
 * Log-file health: restarts (deploy vs unexpected), Discord reconnects,
 * errors by source, upstream failure episodes, disabled plugins and handler
 * errors, from the line shapes the bots write; and the bounded file reader.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  LogHealthCollector,
  readBotLogHealth,
} from '../../../../src/application/ops-digest/log-health';
import { digestPeriod } from '../../../../src/application/ops-digest/period';
import { createHostStats } from '../../../../src/infra/link-preview';
import { HostReporter } from '../../../../src/plugins/social-link-preview/internal/host-report';
import { spyLogger } from '../../../fixtures/runtime';

const period = digestPeriod('daily', '2026-12-07', 'Asia/Taipei');
/** 2026-12-06 local starts at 2026-12-05T16:00Z. */
const at = (hhmm: string, day = '2026-12-06'): string => {
  const ms = Date.parse(`${day}T${hhmm}:00.000+08:00`);
  return new Date(ms).toISOString();
};

type Line = Record<string, unknown>;
const line = (level: number, time: string, msg: string, fields: Line = {}): Line => ({
  level,
  time,
  ...fields,
  msg,
});

const ONLINE = 'ops:bot.online | Nijika is online.';
const SIGNAL = 'termination signal received; initiating graceful shutdown';

const collect = (lines: readonly Line[]) => {
  const collector = new LogHealthCollector(period);
  for (const record of lines) collector.add(record);
  return collector.result();
};

describe('LogHealthCollector', () => {
  it('tells deploys from unexpected restarts and measures their downtime', () => {
    const health = collect([
      line(30, at('03:00'), SIGNAL, { signal: 'SIGTERM' }),
      line(30, at('03:00').replace(':00.000Z', ':20.000Z'), ONLINE),
      line(30, at('12:00'), ONLINE),
      line(60, at('18:00'), 'uncaughtException; initiating graceful shutdown'),
      line(30, at('18:01'), ONLINE),
    ]);
    expect(health.restarts).toEqual({ deploy: 1, unexpected: 2 });
    expect(health.unexpectedAtMs).toEqual([Date.parse(at('12:00')), Date.parse(at('18:01'))]);
    expect(health.downtimeMs).toBe(20_000 + 60_000);
  });

  it('counts a deploy whose signal fell on the previous day', () => {
    const health = collect([
      line(30, at('23:59', '2026-12-05'), SIGNAL),
      line(30, at('00:00'), ONLINE),
    ]);
    expect(health.restarts).toEqual({ deploy: 1, unexpected: 0 });
    expect(health.downtimeMs).toBe(0);
  });

  it('counts errors by component, plugin or headline, warnings and shard events', () => {
    const health = collect([
      line(50, at('01:00'), 'social-feed: timeline fetch failed unexpectedly', {
        component: 'social-feed',
      }),
      line(50, at('01:05'), 'social-feed: timeline fetch failed unexpectedly', {
        component: 'social-feed',
      }),
      line(50, at('02:00'), 'errorLogger', { plugin: 'earthquake', guildId: '1' }),
      line(50, at('02:30'), 'errorLogger'),
      line(40, at('03:00'), 'discord shard disconnected (discord.js will attempt to reconnect)'),
      line(30, at('03:00'), 'discord shard reconnecting', { shardId: 0 }),
      line(30, at('03:01'), 'discord shard resumed its session', { shardId: 0, replayedEvents: 3 }),
      line(30, at('04:00'), 'discord shard reconnecting', { shardId: 0 }),
      line(30, at('04:01'), 'discord shard ready', { shardId: 0, unavailableGuilds: 0 }),
    ]);
    expect(health.errors).toBe(4);
    expect(health.warnings).toBe(1);
    expect(health.errorSources).toEqual([
      { source: 'social-feed', count: 2 },
      { source: 'earthquake', count: 1 },
      { source: 'errorLogger', count: 1 },
    ]);
    expect(health.reconnects).toBe(2);
    expect(health.resumed).toBe(1);
  });

  it('pairs upstream failures with their recovery', () => {
    const feed = { component: 'social-feed', platform: 'x', account: 'someone', guildIds: ['1'] };
    const health = collect([
      line(40, at('01:00'), 'social-feed: timeline fetch failing; retrying every poll', {
        ...feed,
        failure: 'FEED_NOT_FOUND 404',
      }),
      line(30, at('01:40'), 'social-feed: timeline fetch recovered', {
        ...feed,
        failures: 8,
        durationMs: 40 * 60_000,
      }),
      line(40, at('05:00'), 'CWA earthquake report poll failed; retrying every interval', {
        component: 'earthquake-report',
        failure: 'HTTP 503',
      }),
      line(40, at('05:01'), 'CWA earthquake report poll failed; retrying every interval', {
        component: 'earthquake-report',
        failure: 'ETIMEDOUT',
      }),
      line(30, at('05:04'), 'CWA earthquake report poll recovered', {
        component: 'earthquake-report',
        failure: 'ETIMEDOUT',
      }),
    ]);
    expect(health.upstream).toEqual([
      { source: 'cwa', episodes: 1, longestMs: 4 * 60_000, open: 0, failingAllDay: [] },
      { source: 'feed', episodes: 1, longestMs: 40 * 60_000, open: 0, failingAllDay: [] },
    ]);
  });

  it('dates an open outage from when it began, not from when it was reported', () => {
    const health = collect([
      line(40, at('23:30'), 'social-feed: timeline fetch failing; retrying every poll', {
        component: 'social-feed',
        platform: 'x',
        account: 'late',
        failures: 7,
        durationMs: 30 * 60_000,
      }),
    ]);
    expect(health.upstream).toEqual([
      { source: 'feed', episodes: 1, longestMs: 60 * 60_000, open: 1, failingAllDay: [] },
    ]);
  });

  it('reports an account failing through the whole period', () => {
    const feed = { component: 'social-feed', platform: 'x', account: 'gone' };
    const health = collect([
      line(
        40,
        at('10:00', '2026-12-05'),
        'social-feed: timeline fetch failing; retrying every poll',
        feed,
      ),
      line(40, at('00:10'), 'social-feed: account still not found; check the subscription', {
        ...feed,
        durationMs: 14 * 3_600_000,
      }),
      line(40, at('08:00'), 'social-feed: timeline fetch failing; retrying every poll', {
        ...feed,
        account: 'flaky',
      }),
    ]);
    const [summary] = health.upstream;
    expect(summary).toMatchObject({
      source: 'feed',
      episodes: 2,
      open: 2,
      failingAllDay: ['x/gone'],
    });
  });

  it('ends the episodes a restart interrupted', () => {
    const health = collect([
      line(40, at('01:00'), 'CWA earthquake report poll failed; retrying every interval'),
      line(30, at('01:30'), ONLINE),
    ]);
    expect(health.upstream).toEqual([
      { source: 'cwa', episodes: 1, longestMs: 30 * 60_000, open: 0, failingAllDay: [] },
    ]);
  });

  it('lists disabled plugins and handler errors with trace ids', () => {
    const health = collect([
      line(50, at('01:00'), 'plugin lifecycle hook threw; plugin disabled', {
        plugin: 'social-feed',
        phase: 'onReady',
      }),
      line(50, at('02:00'), 'router: handler failed in cmd:/talk', {
        component: 'router',
        feature: 'cmd:/talk',
        traceId: 'abc123',
        guildId: '1',
      }),
      line(
        30,
        at('02:00'),
        'ops:router.handler_error | handler boundary error in cmd:/talk (traceId=abc123).',
      ),
    ]);
    expect(health.disabledPlugins).toEqual(['social-feed']);
    expect(health.handlerErrors).toEqual([{ feature: 'cmd:/talk', traceId: 'abc123' }]);
  });

  it('ignores records outside the period and records without a time', () => {
    const health = collect([
      line(50, at('23:00', '2026-12-05'), 'errorLogger'),
      line(50, at('00:30', '2026-12-07'), 'errorLogger'),
      { level: 50, msg: 'errorLogger' },
      line(30, at('12:00', '2026-12-07'), ONLINE),
    ]);
    expect(health.errors).toBe(0);
    expect(health.restarts).toEqual({ deploy: 0, unexpected: 0 });
  });

  describe('link-preview proxy reports', () => {
    const REPORT = 'social-link-preview: proxy host report';
    const row = (host: string, counts: Line = {}): Line => ({
      host,
      asked: 0,
      video: 0,
      image: 0,
      weakImage: 0,
      text: 0,
      unusable: 0,
      failed: 0,
      benched: 0,
      answerMs: 0,
      ...counts,
    });

    it('sums the hourly lines per source and host, in reported order', () => {
      const health = collect([
        line(30, at('09:00'), REPORT, {
          provider: 'threads',
          hosts: [
            row('fzthreads.com', { asked: 4, video: 3, image: 1, answerMs: 4000 }),
            row('viewthreads.com', { asked: 4, image: 4, answerMs: 1200 }),
          ],
        }),
        line(30, at('09:00'), REPORT, {
          provider: 'instagram',
          hosts: [row('oginstagram.com', { asked: 2, video: 2, answerMs: 600 })],
        }),
        // After a restart the bot starts from zero; lines are deltas.
        line(30, at('10:00'), REPORT, {
          provider: 'threads',
          hosts: [row('fzthreads.com', { asked: 1, failed: 1, benched: 2 })],
        }),
      ]);
      expect(health.previewSources).toEqual([
        {
          provider: 'threads',
          ...row('fzthreads.com', {
            asked: 5,
            video: 3,
            image: 1,
            failed: 1,
            benched: 2,
            answerMs: 4000,
          }),
        },
        { provider: 'threads', ...row('viewthreads.com', { asked: 4, image: 4, answerMs: 1200 }) },
        { provider: 'instagram', ...row('oginstagram.com', { asked: 2, video: 2, answerMs: 600 }) },
      ]);
    });

    it('leaves out reports written outside the period', () => {
      const health = collect([
        line(30, at('23:59', '2026-12-05'), REPORT, {
          provider: 'threads',
          hosts: [row('fzthreads.com', { asked: 9 })],
        }),
        line(30, at('00:00', '2026-12-07'), REPORT, {
          provider: 'threads',
          hosts: [row('fzthreads.com', { asked: 9 })],
        }),
      ]);
      expect(health.previewSources).toEqual([]);
    });

    it('files a report under the start of its interval, not the time it was written', () => {
      const report = (time: string, since: unknown, asked: number): Line =>
        line(30, time, REPORT, {
          provider: 'threads',
          since,
          hosts: [row('fzthreads.com', { asked })],
        });
      const health = collect([
        // The last hour of the day before, written at midnight: not this period.
        report(at('00:00'), at('23:00', '2026-12-05'), 100),
        // The last hour of this day, written as the next one starts: this period.
        report(at('00:00', '2026-12-07'), at('23:00'), 1),
        // An unreadable or later `since` falls back to the time of the line.
        report(at('09:00'), 'soon', 2),
        report(at('09:00'), at('10:00'), 4),
      ]);
      expect(health.previewSources).toEqual([
        { provider: 'threads', ...row('fzthreads.com', { asked: 7 }) },
      ]);
    });

    it('skips malformed lines and rows without failing the rest', () => {
      const health = collect([
        line(30, at('09:00'), REPORT, { provider: 'threads' }),
        line(30, at('09:00'), REPORT, { hosts: [row('a.example', { asked: 1 })] }),
        line(30, at('09:00'), REPORT, {
          provider: 'threads',
          hosts: [
            'nonsense',
            row('', { asked: 1 }),
            row('b.example', { asked: -1 }),
            row('c.example', { asked: 'many' }),
            row('ok.example', { asked: 2, text: 2 }),
          ],
        }),
      ]);
      expect(health.previewSources).toEqual([
        { provider: 'threads', ...row('ok.example', { asked: 2, text: 2 }) },
      ]);
    });

    it('reads the line the link-preview plugin actually writes', () => {
      const stats = createHostStats();
      stats.record('threads', 'fzthreads.com', 'video', 800);
      stats.record('threads', 'fzthreads.com', 'failed', 6000);
      stats.record('threads', 'viewthreads.com', 'benched', 0);
      const written: Line[] = [];
      const logger = spyLogger();
      logger.info.mockImplementation((fields: Line, msg: string) => {
        written.push(line(30, at('09:00'), msg, fields));
      });
      new HostReporter(stats, logger).stop();

      expect(written.every((w) => LogHealthCollector.wanted(JSON.stringify(w)))).toBe(true);
      expect(collect(written).previewSources).toEqual([
        {
          provider: 'threads',
          ...row('fzthreads.com', { asked: 2, video: 1, failed: 1, answerMs: 800 }),
        },
        { provider: 'threads', ...row('viewthreads.com', { benched: 1 }) },
      ]);
    });

    it('is a line the bounded reader keeps', () => {
      expect(LogHealthCollector.wanted(JSON.stringify(line(30, at('09:00'), REPORT)))).toBe(true);
    });
  });

  it('only parses lines that can matter', () => {
    expect(LogHealthCollector.wanted('{"level":30,"time":"x","msg":"MESSAGE_CREATE"}')).toBe(false);
    expect(LogHealthCollector.wanted('{"level":50,"time":"x","msg":"errorLogger"}')).toBe(true);
    expect(LogHealthCollector.wanted(`{"level":30,"msg":"${ONLINE}"}`)).toBe(true);
  });
});

describe('readBotLogHealth', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const write = (file: string, lines: readonly (Line | string)[]): void => {
    writeFileSync(
      file,
      lines.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n'),
    );
  };

  it('reads the bot and guild files of the period and the days around it', async () => {
    root = mkdtempSync(join(tmpdir(), 'ops-digest-logs-'));
    const guildDir = join(root, '123456789012345678');
    mkdirSync(guildDir);
    mkdirSync(join(root, 'backup'));
    write(join(root, '2026-12-05.log'), [line(30, at('23:59', '2026-12-05'), SIGNAL)]);
    write(join(root, '2026-12-06.log'), [
      line(30, at('00:00'), ONLINE),
      'not json',
      line(30, at('00:00'), 'MESSAGE_CREATE'),
    ]);
    write(join(guildDir, '2026-12-06.log'), [
      line(50, at('09:00'), 'errorLogger', { guildId: '1' }),
    ]);
    write(join(guildDir, '2026-12-07.log'), [line(50, at('00:30', '2026-12-07'), 'errorLogger')]);
    write(join(root, 'backup', '2026-12-06.log'), [line(50, at('09:00'), 'errorLogger')]);

    const health = await readBotLogHealth(root, period.days, period);
    expect(health.restarts).toEqual({ deploy: 1, unexpected: 0 });
    expect(health.errors).toBe(1);
    expect(health.truncated).toBe(false);
  });

  it('stops at the byte cap and skips overlong lines', async () => {
    root = mkdtempSync(join(tmpdir(), 'ops-digest-logs-'));
    const error = line(50, at('09:00'), 'errorLogger', { pad: 'x'.repeat(100) });
    write(join(root, '2026-12-06.log'), [
      line(50, at('08:00'), 'errorLogger', { pad: 'y'.repeat(5_000) }),
      ...Array.from({ length: 20 }, () => error),
    ]);
    const health = await readBotLogHealth(root, period.days, period, {
      maxBytesPerFile: 1_000,
      maxLineLength: 1_000,
    });
    expect(health.truncated).toBe(true);
    expect(health.errors).toBeLessThan(20);
  });

  it('rejects when the bot directory cannot be listed', async () => {
    await expect(
      readBotLogHealth(join(tmpdir(), 'ops-digest-missing-dir'), period.days, period),
    ).rejects.toThrow();
  });
});
