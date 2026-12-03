/**
 * Guard and failure paths of the roll-call service: missing guilds and
 * databases, failed writes, cards that cannot be redrawn, deadlines that
 * passed and recovery after a restart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { err, ok } from '../../../src/core/result';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';
import {
  checkIn,
  closeRollCall,
  rebootRollCalls,
  startRollCall,
  type RollCallDeps,
} from '../../../src/application/roll-call/roll-call';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import { echoTranslator, spyLogger } from '../../fixtures/runtime';

const GUILD = 'g1';
const NOW = Date.UTC(2026, 0, 15, 12);
const failure = () => databaseErrorFrom(new Error('down'), { operation: 'test' });
const doc = (overrides: Record<string, unknown> = {}) => ({
  message_id: 'm1',
  channel_id: 'c1',
  creator_id: 'caller',
  persona: 'Bot',
  targets: ['u1', 'u2'],
  present: [] as string[],
  closed: false,
  ...overrides,
});

interface BuildOptions {
  stored?: ReturnType<typeof doc> | undefined;
  repos?: boolean;
  guild?: boolean;
  cached?: boolean;
  sendable?: boolean;
  fetched?: unknown;
}
const build = (options: BuildOptions = {}) => {
  const stored = 'stored' in options ? options.stored : doc();
  const edit = vi.fn(async (_options: unknown) => undefined);
  const send = vi.fn(async (_options: unknown) => ({
    id: 'posted',
    delete: vi.fn(async () => undefined),
  }));
  const channel = {
    id: 'c1',
    isSendable: () => options.sendable ?? true,
    send,
    messages: { fetch: vi.fn(async (_id: string) => ({ edit })) },
  };
  const rollCall = {
    create: vi.fn(async (input: Record<string, unknown>) => ok(doc(input))),
    findByMessageId: vi.fn(async (_id: string) => ok(stored)),
    checkIn: vi.fn(async (_id: string, _user: string) => ok(false)),
    close: vi.fn(async (_id: string, _purge: Date) => ok(true)),
    listOpen: vi.fn(async () => ok(stored ? [stored] : [])),
  };
  const activity = { addAttendance: vi.fn(async () => ok(true)) };
  const fetchChannel = vi.fn(async (_id: string) => options.fetched ?? null);
  const logger = spyLogger();
  const guild = {
    id: GUILD,
    channels: { cache: new Map(options.cached === false ? [] : [['c1', channel]]) },
  };
  const deps = {
    client: {
      guilds: { cache: new Map(options.guild === false ? [] : [[GUILD, guild]]) },
      channels: { fetch: fetchChannel },
    },
    registry: {
      getRepos: () => (options.repos === false ? undefined : { rollCall, activity }),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    logger,
    translator: echoTranslator(),
  } as unknown as RollCallDeps;
  return { deps, rollCall, activity, channel, edit, send, fetchChannel, logger, guild };
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('closeRollCall guards', () => {
  it('reports false without a guild or a database', async () => {
    const noGuild = build({ guild: false });
    expect(await closeRollCall(noGuild.deps, GUILD, 'm1')).toBe(false);
    expect(noGuild.rollCall.close).not.toHaveBeenCalled();
    const noDb = build({ repos: false });
    expect(await closeRollCall(noDb.deps, GUILD, 'm1')).toBe(false);
  });

  it('rethrows a failed close and records nothing', async () => {
    const { deps, rollCall, activity } = build();
    rollCall.close.mockResolvedValueOnce(err(failure()) as never);
    await expect(closeRollCall(deps, GUILD, 'm1')).rejects.toThrow();
    expect(activity.addAttendance).not.toHaveBeenCalled();
  });

  it('reports false when the record is gone and skips attendance without an activity', async () => {
    const gone = build({ stored: undefined });
    expect(await closeRollCall(gone.deps, GUILD, 'm1')).toBe(false);
    const standalone = build();
    expect(await closeRollCall(standalone.deps, GUILD, 'm1')).toBe(true);
    expect(standalone.activity.addAttendance).not.toHaveBeenCalled();
  });

  it('rethrows a failed read of the stored roll call', async () => {
    const { deps, rollCall } = build();
    rollCall.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(closeRollCall(deps, GUILD, 'm1')).rejects.toThrow();
  });

  it('closes without redrawing when the database disappears between the two steps', async () => {
    const { deps, edit } = build();
    let calls = 0;
    const repos = deps.registry.getRepos(GUILD);
    vi.spyOn(deps.registry, 'getRepos').mockImplementation(() =>
      ++calls === 1 ? repos : undefined,
    );
    expect(await closeRollCall(deps, GUILD, 'm1')).toBe(false);
    expect(edit).not.toHaveBeenCalled();
  });

  it('redraws through the API channel when the guild cache lacks it', async () => {
    const built = build({ cached: false });
    built.fetchChannel.mockResolvedValue(built.channel);
    expect(await closeRollCall(built.deps, GUILD, 'm1')).toBe(true);
    expect(built.fetchChannel).toHaveBeenCalledWith('c1');
    expect(built.edit).toHaveBeenCalledTimes(1);
  });

  it.each<[string, BuildOptions]>([
    ['cannot be fetched', { cached: false, fetched: null }],
    ['cannot send', { sendable: false }],
  ])('still closes when the card channel %s', async (_name, options) => {
    const { deps, edit, logger } = build(options);
    expect(await closeRollCall(deps, GUILD, 'm1')).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs a card that cannot be edited and still closes', async () => {
    const { deps, edit, logger } = build();
    const failureToEdit = new Error('missing access');
    edit.mockRejectedValueOnce(failureToEdit);
    expect(await closeRollCall(deps, GUILD, 'm1')).toBe(true);
    expect(logger.error).toHaveBeenCalledWith({ err: failureToEdit }, 'errorLogger');
  });
});

describe('startRollCall', () => {
  const guildOf = (deps: RollCallDeps) => deps.client.guilds.cache.get(GUILD)!;
  const args = (built: ReturnType<typeof build>, extra: Record<string, unknown> = {}) => ({
    guild: guildOf(built.deps),
    channel: built.channel as never,
    creatorId: 'caller',
    targets: ['u1', 'u2'],
    persona: 'Bot',
    ...extra,
  });

  it('answers no_db without posting anything', async () => {
    const built = build({ repos: false });
    expect(await startRollCall(built.deps, args(built))).toBe('no_db');
    expect(built.send).not.toHaveBeenCalled();
  });

  it('stores the activity and deadline and schedules the close for a future deadline', async () => {
    const built = build();
    const deadline = NOW + 10 * 60_000;
    expect(await startRollCall(built.deps, args(built, { activityId: 'a1', deadline }))).toBe(
      'started',
    );
    expect(built.rollCall.create).toHaveBeenCalledWith(
      expect.objectContaining({ activity_id: 'a1', deadline }),
    );
    const job = [...built.deps.jobMap.values()][0];
    expect(job?.nextInvocation()?.getTime()).toBe(deadline);
    for (const scheduled of built.deps.jobMap.values()) scheduled.cancel();
  });

  it('schedules nothing without a deadline', async () => {
    const built = build();
    await startRollCall(built.deps, args(built));
    expect(built.deps.jobMap.size).toBe(0);
    expect(built.rollCall.create.mock.calls[0]?.[0]).not.toHaveProperty('deadline');
    expect(built.rollCall.create.mock.calls[0]?.[0]).not.toHaveProperty('activity_id');
  });
});

describe('checkIn outcomes', () => {
  it('cannot find the roll call without a guild or a database', async () => {
    expect(await checkIn(build({ guild: false }).deps, GUILD, 'm1', 'u1')).toBe('not_found');
    expect(await checkIn(build({ repos: false }).deps, GUILD, 'm1', 'u1')).toBe('not_found');
  });

  it('rethrows failed reads and writes', async () => {
    const writing = build();
    writing.rollCall.checkIn.mockResolvedValueOnce(err(failure()) as never);
    await expect(checkIn(writing.deps, GUILD, 'm1', 'u1')).rejects.toThrow();
    const reading = build();
    reading.rollCall.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    await expect(checkIn(reading.deps, GUILD, 'm1', 'u1')).rejects.toThrow();
  });

  it('tells a vanished roll call from a closed one', async () => {
    expect(await checkIn(build({ stored: undefined }).deps, GUILD, 'm1', 'u1')).toBe('not_found');
    expect(await checkIn(build({ stored: doc({ closed: true }) }).deps, GUILD, 'm1', 'u1')).toBe(
      'closed',
    );
  });

  it('logs a redraw that fails after a successful check-in', async () => {
    const { deps, rollCall, logger } = build();
    rollCall.checkIn.mockResolvedValueOnce(ok(true));
    rollCall.findByMessageId.mockResolvedValueOnce(err(failure()) as never);
    expect(await checkIn(deps, GUILD, 'm1', 'u1')).toBe('checked_in');
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('rebootRollCalls', () => {
  it('closes at once a roll call whose deadline passed while the bot was down', async () => {
    const { deps, rollCall } = build({ stored: doc({ deadline: NOW - 1000 }) });
    await rebootRollCalls(deps);
    await vi.advanceTimersByTimeAsync(0);
    expect(rollCall.close).toHaveBeenCalledWith('m1', expect.any(Date));
  });

  it('logs a close that fails when run from the restart', async () => {
    const { deps, rollCall, logger } = build({ stored: doc({ deadline: NOW - 1000 }) });
    rollCall.close.mockResolvedValueOnce(err(failure()) as never);
    await rebootRollCalls(deps);
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('schedules the close of a roll call that is still open, and ignores one without a deadline', async () => {
    const future = build({ stored: doc({ deadline: NOW + 60_000 }) });
    await rebootRollCalls(future.deps);
    expect([...future.deps.jobMap.values()][0]?.nextInvocation()?.getTime()).toBe(NOW + 60_000);
    for (const job of future.deps.jobMap.values()) job.cancel();
    const open = build();
    await rebootRollCalls(open.deps);
    expect(open.deps.jobMap.size).toBe(0);
    expect(open.rollCall.close).not.toHaveBeenCalled();
  });

  it('skips guilds without a database and rebuilds only the recovered guild', async () => {
    const noDb = build({ repos: false });
    await rebootRollCalls(noDb.deps, GUILD);
    expect(noDb.rollCall.listOpen).not.toHaveBeenCalled();
    const recovered = build();
    await rebootRollCalls(recovered.deps, GUILD);
    expect(recovered.rollCall.listOpen).toHaveBeenCalledTimes(1);
  });

  it('logs after the read keeps failing', async () => {
    const { deps, rollCall, logger } = build();
    rollCall.listOpen.mockResolvedValue(err(failure()) as never);
    const done = rebootRollCalls(deps);
    await vi.runAllTimersAsync();
    await done;
    expect(rollCall.listOpen).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
