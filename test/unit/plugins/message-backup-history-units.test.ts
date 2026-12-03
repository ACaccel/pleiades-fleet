import { ChannelType, type Guild, type GuildBasedChannel } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../src/core/logger';
import type { ArchiveHistoryCheckpoint as HistoryCheckpoint } from '../../../src/core/archive/types';
import { historyBefore } from '../../../src/plugins/message-backup/flow/history-boundary';
import { revalidateKnownSource } from '../../../src/plugins/message-backup/runtime/history-inventory';
import { HistoryScanLedger } from '../../../src/plugins/message-backup/runtime/history-ledger';
import {
  advanceHistoryCheckpoint,
  initialHistoryCheckpoint,
  parseHistoryPage,
} from '../../../src/plugins/message-backup/runtime/history-source';
import { buildFakeClient } from '../../fixtures/discord/client-builder';

const logger = createLogger({ level: 'silent', pretty: false });
const channel = (id: string): GuildBasedChannel => ({ id }) as unknown as GuildBasedChannel;
const ids = (from: number, count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, index) => ({ id: String(from - index) }));

describe('parseHistoryPage', () => {
  it('ends the source on a short page and tracks the oldest id', () => {
    expect(parseHistoryPage([{ id: '9' }, { id: '7' }], '10', undefined)).toEqual({
      messages: [{ id: '9' }, { id: '7' }],
      oldest: '7',
      done: true,
    });
  });

  it('continues after a full page above the lower bound', () => {
    const page = parseHistoryPage(ids(1000, 100), '1001', '1');
    expect(page.done).toBe(false);
    expect(page.oldest).toBe('901');
    expect(page.messages).toHaveLength(100);
  });

  it('drops messages at or below the lower bound and ends the source there', () => {
    const page = parseHistoryPage(ids(1000, 100), '1001', '950');
    expect(page.done).toBe(true);
    expect(page.messages).toHaveLength(50);
    expect(page.messages.at(-1)).toEqual({ id: '951' });
  });

  it.each([
    { name: 'a non-numeric id', page: [{ id: 'x' }], error: 'Invalid history message id' },
    { name: 'a missing id', page: [{}], error: 'Invalid history message id' },
    { name: 'an id at the cursor', page: [{ id: '10' }], error: 'History cursor did not advance' },
    {
      name: 'a repeated id',
      page: [{ id: '9' }, { id: '9' }],
      error: 'Duplicate history message id',
    },
  ])('rejects $name', ({ page, error }) => {
    expect(() => parseHistoryPage(page, '10', undefined)).toThrow(error);
  });
});

describe('history checkpoints', () => {
  const hooks = { runId: 'run', cutoff: 1_700_000_000_000, full: false, overlapMinutes: 60 };

  it('starts a source at the cutoff, bounded below by its watermark when incremental', () => {
    const watermark = '1180591620717411303';
    const first = initialHistoryCheckpoint(hooks, false, watermark, 5);
    expect(first).toMatchObject({
      runId: 'run',
      cutoff: hooks.cutoff,
      before: historyBefore(new Date(hooks.cutoff)),
      complete: false,
      scanned: 0,
      pageSequence: 0,
      startedAt: 5,
    });
    expect(first.lower).toBeDefined();
    expect(initialHistoryCheckpoint(hooks, true, watermark, 5).lower).toBeUndefined();
    expect(initialHistoryCheckpoint({ ...hooks, full: true }, false, watermark, 5).lower).toBe(
      undefined,
    );
    expect(initialHistoryCheckpoint(hooks, false, 'not-a-snowflake', 5).lower).toBeUndefined();
  });

  it('acknowledges a page by moving the cursor and adding its counts', () => {
    const checkpoint: HistoryCheckpoint = {
      runId: 'run',
      cutoff: 1,
      before: '100',
      complete: false,
      scanned: 4,
      admitted: 3,
      pageSequence: 2,
      latest: '95',
    };
    const page = { messages: [{ id: '99' }, { id: '80' }], oldest: '80', done: true };
    expect(advanceHistoryCheckpoint(checkpoint, page, 1, 2)).toEqual({
      ...checkpoint,
      before: '80',
      complete: true,
      scanned: 6,
      admitted: 4,
      pageAdmitted: 1,
      pageSequence: 3,
      latest: '99',
    });
    const empty = { runId: 'run', cutoff: 1, before: '100', complete: false };
    const next = advanceHistoryCheckpoint(empty, { messages: [], oldest: '100', done: true }, 0, 0);
    expect(next).not.toHaveProperty('latest');
    expect(next).toMatchObject({ scanned: 0, admitted: 0, pageSequence: 1 });
  });
});

describe('HistoryScanLedger', () => {
  const ledger = (failed = vi.fn(), signal = new AbortController().signal) =>
    new HistoryScanLedger({
      guildId: 'guild',
      logger,
      retry: { attempts: 2, baseMs: 10, maxMs: 100 },
      hooks: { signal, failed, knownChannelIds: ['1'] },
    });
  const transient = Object.assign(new Error('bad gateway'), { status: 502 });
  const deleted = Object.assign(new Error('unknown channel'), { code: 10003 });

  it('retries a transient failure within the sweep, then reports it', () => {
    const failed = vi.fn();
    const l = ledger(failed);
    expect(l.failed(channel('1'), 'fetching', transient)).toBe(10);
    expect(failed).not.toHaveBeenCalled();
    expect(l.failed(channel('1'), 'fetching', transient)).toBeUndefined();
    expect(failed).toHaveBeenCalledWith(String(transient));
    l.beginSweep();
    expect(l.failed(channel('1'), 'fetching', transient)).toBe(10);
    const [issue] = l.finish().issues;
    expect(issue).toMatch(/^1: Error: bad gateway \[trace [0-9a-f]{8}\]$/);
  });

  it('keeps one trace id per source across attempts', () => {
    const l = ledger();
    l.failed(channel('1'), 'fetching', transient);
    l.failed(channel('1'), 'fetching', transient);
    expect(new Set(l.finish().issues.map((issue) => issue.slice(-15)))).toHaveProperty('size', 1);
  });

  it('records a stopped source without a retry or trace', () => {
    const controller = new AbortController();
    controller.abort();
    const failed = vi.fn();
    const l = ledger(failed, controller.signal);
    expect(l.failed(channel('2'), 'loading', new Error('stop'))).toBeUndefined();
    expect(failed).toHaveBeenCalledWith('Error: stop');
    expect(l.finish().issues).toEqual(['2: Error: stop']);
  });

  it('closes a source failure when the source later completes', () => {
    const l = ledger();
    l.failed(channel('3'), 'fetching', new TypeError('defect'));
    l.succeeded('3');
    l.committed(7);
    expect(l.isCompleted('3')).toBe(true);
    expect(l.finish()).toEqual({ scanned: 7, channels: 1, issues: [], gaps: [] });
  });

  it('turns an inaccessible failure into a known gap only once confirmed', () => {
    const l = ledger();
    l.failed(channel('4'), 'fetching', deleted);
    l.confirmGap('5');
    expect(l.finish().issues).toHaveLength(1);
    l.confirmGap('4');
    expect(l.finish().issues).toEqual([]);
    l.failed(channel('4'), 'fetching', transient);
    l.confirmGap('4');
    expect(l.finish().issues).toHaveLength(1);
  });

  it('deduplicates issues and gaps and tracks known sources', () => {
    const l = ledger();
    l.issue('a');
    l.issue('a');
    l.sourceIssue('6', 'a');
    l.gap('g');
    l.gap('g');
    l.addKnown('7');
    l.forgetKnown('1');
    expect(l.finish()).toMatchObject({ issues: ['a'], gaps: ['g'] });
    expect([...l.knownIds]).toEqual(['7']);
  });
});

describe('revalidateKnownSource', () => {
  const guild = { id: 'guild' } as Guild;
  const setup = (fetch: () => Promise<unknown>, signal = new AbortController().signal) => {
    const revalidated = vi.fn(async () => {});
    const found = vi.fn();
    const l = new HistoryScanLedger({
      guildId: 'guild',
      logger,
      retry: { attempts: 1, baseMs: 1, maxMs: 1 },
      hooks: { signal, knownChannelIds: ['10'] },
    });
    const client = buildFakeClient({ channels: { fetch: vi.fn(fetch) } });
    const hooks = {
      signal,
      revalidated,
      request: <T>(_key: string, operation: () => Promise<T>) => operation(),
    };
    const run = (channelId = '10') =>
      revalidateKnownSource(guild, client, hooks, l, { channelId, sweep: 0, found });
    return { revalidated, found, ledger: l, run };
  };
  const located = (type: ChannelType, allowed = true) => ({
    id: '10',
    type,
    guild: { id: 'guild', members: { me: {} } },
    permissionsFor: () => ({ has: () => allowed }),
    messages: { fetch: vi.fn() },
  });

  it('hands back a readable source before reporting it', async () => {
    const source = located(ChannelType.GuildText);
    const f = setup(async () => source);
    f.revalidated.mockImplementation(async () => {
      expect(f.found).toHaveBeenCalledWith(source);
    });
    await expect(f.run()).resolves.toBeUndefined();
    expect(f.revalidated).toHaveBeenCalledWith('10', 'readable', source);
  });

  it('records a permission gap for a source it can no longer read', async () => {
    const f = setup(async () => located(ChannelType.GuildText, false));
    await f.run();
    expect(f.found).not.toHaveBeenCalled();
    expect(f.revalidated).toHaveBeenCalledWith(
      '10',
      'denied',
      expect.anything(),
      expect.any(String),
    );
    expect(f.ledger.finish().gaps).toEqual(['10: missing-view-channel']);
  });

  it('records a container channel as unknown and an unsupported type as a gap', async () => {
    const forum = setup(async () => located(ChannelType.GuildForum));
    await forum.run();
    expect(forum.revalidated).toHaveBeenCalledWith('10', 'unknown', expect.anything());
    expect(forum.ledger.finish().gaps).toEqual([]);
    const dm = setup(async () => ({ ...located(ChannelType.DM), type: 99 }));
    await dm.run();
    expect(dm.ledger.finish().gaps).toEqual(['10: unsupported-known-channel-type']);
  });

  it('forgets a deleted source', async () => {
    const f = setup(async () => {
      throw Object.assign(new Error('unknown channel'), { code: 10003 });
    });
    await f.run();
    expect(f.revalidated).toHaveBeenCalledWith(
      '10',
      'deleted',
      undefined,
      'discord-unknown-channel',
    );
    expect([...f.ledger.knownIds]).toEqual([]);
  });

  it('keeps a failed lookup as a source issue and an invalid id as unknown', async () => {
    const f = setup(async () => {
      throw new Error('boom');
    });
    await f.run();
    expect(f.ledger.finish().issues).toEqual(['10: Error: boom']);
    await f.run('bad');
    expect(f.revalidated).toHaveBeenLastCalledWith(
      'bad',
      'unknown',
      undefined,
      'Error: invalid-prior-channel-id',
    );
  });

  it('stops without classifying when the scan was aborted', async () => {
    const controller = new AbortController();
    const f = setup(async () => {
      controller.abort();
      throw new Error('aborted');
    }, controller.signal);
    await expect(f.run()).resolves.toBe('stopped');
    expect(f.revalidated).not.toHaveBeenCalled();
  });
});
