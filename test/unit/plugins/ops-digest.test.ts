/**
 * OpsDigestPlugin: the daily cron in the digest zone, one post per period
 * across reruns and restarts, the weekly card on its weekday, catch-up on
 * ready and on hub recovery, and failures that post nothing, release the
 * claim and retry.
 */
import { ContainerBuilder } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as OpsDigestModule from '../../../src/application/ops-digest';
import type * as RepositoriesModule from '../../../src/persistence/repositories';

import { TOKENS } from '../../../src/bot/tokens';
import { createFakeClock } from '../../../src/core/time';
import { createOpsDigestPlugin } from '../../../src/plugins/ops-digest';
import { buildPluginContext, spyLogger } from '../../fixtures/runtime';

const scheduleJob = vi.fn((spec: unknown, run: () => void) => ({ spec, run, cancel: vi.fn() }));
vi.mock('node-schedule', () => ({
  default: { scheduleJob: (spec: unknown, run: () => void) => scheduleJob(spec, run) },
}));

const buildOpsDigest = vi.fn();
vi.mock('../../../src/application/ops-digest', async (importOriginal) => ({
  ...(await importOriginal<typeof OpsDigestModule>()),
  buildOpsDigest: (...args: unknown[]) => buildOpsDigest(...args),
}));

interface StoredRun {
  state: 'claimed' | 'posted';
  claimedAt: Date;
  messageId?: string;
}
const runs = new Map<string, StoredRun>();
const runCalls = { claim: 0, release: 0 };
vi.mock('../../../src/persistence/repositories', async (importOriginal) => {
  const { ok } = await import('../../../src/core/result');
  const keyOf = (key: { kind: string; period: string }) => `${key.kind}:${key.period}`;
  class FakeRunRepo {
    public async claim(key: { kind: string; period: string }, now: Date, staleBefore: Date) {
      runCalls.claim += 1;
      const stored = runs.get(keyOf(key));
      if (stored !== undefined && (stored.state === 'posted' || stored.claimedAt >= staleBefore)) {
        return ok(false);
      }
      runs.set(keyOf(key), { state: 'claimed', claimedAt: now });
      return ok(true);
    }
    public async markPosted(key: { kind: string; period: string }, messageId: string) {
      const stored = runs.get(keyOf(key));
      if (stored !== undefined) runs.set(keyOf(key), { ...stored, state: 'posted', messageId });
      return ok(undefined);
    }
    public async release(key: { kind: string; period: string }) {
      runCalls.release += 1;
      if (runs.get(keyOf(key))?.state === 'claimed') runs.delete(keyOf(key));
      return ok(undefined);
    }
  }
  return {
    ...(await importOriginal<typeof RepositoriesModule>()),
    MongoOpsDigestRunRepo: FakeRunRepo,
  };
});

const HUB = '100000000000000042';
const CHANNEL = '200000000000000042';
const config = { guildId: HUB, channelId: CHANNEL };
/** Tuesday 2026-12-08 and Monday 2026-12-07, local time in Asia/Taipei. */
const local = (day: string, hhmm: string): number => Date.parse(`${day}T${hhmm}:00+08:00`);

const message = { components: [new ContainerBuilder()], files: [] };

const setup = (options: {
  now: number;
  channelGuild?: string;
  hubDown?: boolean;
  raw?: unknown;
}) => {
  const send = vi.fn(async () => ({ id: `message-${send.mock.calls.length}` }));
  const channel = { guildId: options.channelGuild ?? HUB, isSendable: () => true, send };
  const client = { channels: { fetch: vi.fn(async () => channel) } };
  const connections = {
    getConnection: vi.fn(async () => {
      if (options.hubDown === true) throw new Error('hub down');
      return { models: {} };
    }),
    readDatabase: vi.fn(async () => ({})),
  };
  const clock = createFakeClock(options.now);
  const logger = spyLogger();
  const ctx = buildPluginContext({
    clock,
    logger,
    services: [
      [TOKENS.ConnectionManager, connections],
      [TOKENS.DiscordClient, client],
      [TOKENS.JobMap, new Map()],
    ],
  });
  const plugin = createOpsDigestPlugin({
    config: options.raw ?? config,
    botId: 'konata-id',
    hubGuildId: HUB,
    usageTimeZone: 'Asia/Taipei',
    logRoot: '/logs',
  });
  return { plugin, ctx, send, clock, logger, client };
};

const start = async (env: ReturnType<typeof setup>) => {
  await env.plugin.init?.(env.ctx);
  await env.plugin.onReady?.(env.ctx);
};

const settle = async (claims: number) => {
  await vi.waitFor(() => expect(runCalls.claim).toBe(claims));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => {
  scheduleJob.mockClear();
  buildOpsDigest.mockReset();
  runs.clear();
  runCalls.claim = 0;
  runCalls.release = 0;
});

describe('ops digest plugin', () => {
  it('schedules the daily run in the digest zone and waits for the posting time', async () => {
    buildOpsDigest.mockResolvedValue(message);
    const env = setup({ now: local('2026-12-08', '08:00'), raw: { ...config, time: '09:30' } });
    await start(env);
    expect(scheduleJob).toHaveBeenCalledWith(
      { rule: '30 9 * * *', tz: 'Asia/Taipei' },
      expect.any(Function),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runCalls.claim).toBe(0);
    expect(env.send).not.toHaveBeenCalled();
  });

  it('posts the daily card once per period, across reruns and restarts', async () => {
    buildOpsDigest.mockResolvedValue(message);
    const env = setup({ now: local('2026-12-08', '09:00') });
    await start(env);
    await settle(1);
    expect(env.send).toHaveBeenCalledOnce();
    expect(env.send).toHaveBeenCalledWith(
      expect.objectContaining({ allowedMentions: { parse: [] }, files: [] }),
    );
    expect(buildOpsDigest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'daily', today: '2026-12-08', timeZone: 'Asia/Taipei' }),
    );
    expect(runs.get('daily:2026-12-07')).toMatchObject({ state: 'posted', messageId: 'message-1' });

    const cron = scheduleJob.mock.calls[0]?.[1];
    cron?.();
    await settle(2);
    const restarted = setup({ now: local('2026-12-08', '11:00') });
    await start(restarted);
    await settle(3);
    expect(env.send).toHaveBeenCalledOnce();
    expect(restarted.send).not.toHaveBeenCalled();
  });

  it('also posts the weekly card on its weekday', async () => {
    buildOpsDigest.mockResolvedValue(message);
    const env = setup({ now: local('2026-12-07', '09:00') });
    await start(env);
    await settle(2);
    expect(
      buildOpsDigest.mock.calls.map(([, options]) => (options as { kind: string }).kind),
    ).toEqual(['daily', 'weekly']);
    expect(env.send).toHaveBeenCalledTimes(2);
  });

  it('takes over a claim left by a run that died before posting', async () => {
    buildOpsDigest.mockResolvedValue(message);
    runs.set('daily:2026-12-07', {
      state: 'claimed',
      claimedAt: new Date(local('2026-12-08', '09:00')),
    });
    const env = setup({ now: local('2026-12-08', '09:30') });
    await start(env);
    await settle(1);
    expect(env.send).toHaveBeenCalledOnce();
  });

  it('posts nothing on a build failure, releases the claim and retries later', async () => {
    buildOpsDigest
      .mockRejectedValueOnce(new Error('registry unreadable'))
      .mockResolvedValue(message);
    const env = setup({ now: local('2026-12-08', '09:00') });
    await start(env);
    await settle(1);
    expect(env.send).not.toHaveBeenCalled();
    expect(runCalls.release).toBe(1);
    expect(env.logger.error).toHaveBeenCalledOnce();
    expect(env.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'ops-digest', kind: 'daily', period: '2026-12-07' }),
      'ops-digest: daily digest ending 2026-12-07 not posted',
    );
    const retry = scheduleJob.mock.calls.find(([spec]) => spec instanceof Date);
    expect(retry?.[0]).toEqual(new Date(local('2026-12-08', '09:15')));
    retry?.[1]();
    await settle(2);
    expect(env.send).toHaveBeenCalledOnce();
  });

  it('refuses a channel outside the configured guild', async () => {
    buildOpsDigest.mockResolvedValue(message);
    const env = setup({ now: local('2026-12-08', '09:00'), channelGuild: '123456789012345678' });
    await start(env);
    await settle(1);
    expect(env.send).not.toHaveBeenCalled();
    expect(env.logger.error).toHaveBeenCalledOnce();
  });

  it('logs and posts nothing while the hub database is down', async () => {
    buildOpsDigest.mockResolvedValue(message);
    const env = setup({ now: local('2026-12-08', '09:00'), hubDown: true });
    await start(env);
    await vi.waitFor(() => expect(env.logger.error).toHaveBeenCalledOnce());
    expect(buildOpsDigest).not.toHaveBeenCalled();
  });

  it('catches up when the hub database recovers', async () => {
    buildOpsDigest.mockResolvedValue(message);
    const env = setup({ now: local('2026-12-08', '08:00') });
    await start(env);
    env.clock.set(local('2026-12-08', '10:00'));
    await env.plugin.onGuildDatabaseReady?.(env.ctx, '123456789012345678');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runCalls.claim).toBe(0);
    await env.plugin.onGuildDatabaseReady?.(env.ctx, HUB);
    await settle(1);
    expect(env.send).toHaveBeenCalledOnce();
  });

  it('does nothing when disabled and cancels its jobs on shutdown', async () => {
    const disabled = setup({
      now: local('2026-12-08', '09:00'),
      raw: { ...config, enabled: false },
    });
    await start(disabled);
    expect(scheduleJob).not.toHaveBeenCalled();

    const env = setup({ now: local('2026-12-08', '08:00') });
    await start(env);
    await env.plugin.onShutdown?.(env.ctx);
    const job = scheduleJob.mock.results[0]?.value as { cancel: ReturnType<typeof vi.fn> };
    expect(job.cancel).toHaveBeenCalled();
  });

  it('requires a usage hub when enabled', () => {
    expect(() =>
      createOpsDigestPlugin({
        config,
        botId: 'konata-id',
        hubGuildId: undefined,
        usageTimeZone: 'Asia/Taipei',
        logRoot: undefined,
      }),
    ).toThrow();
    expect(() =>
      createOpsDigestPlugin({
        config: { ...config, enabled: false },
        botId: 'konata-id',
        hubGuildId: undefined,
        usageTimeZone: 'Asia/Taipei',
        logRoot: undefined,
      }),
    ).not.toThrow();
  });
});
