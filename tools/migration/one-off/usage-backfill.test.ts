import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DatabaseError } from '../../../src/core/errors/external-service-error';
import { err, ok } from '../../../src/core/result';
import type { UsageRepo } from '../../../src/persistence/repositories';
import {
  applyCounts,
  collectUsage,
  describeGuild,
  featureOfLogLine,
  loadContextMenuNames,
  rowsOf,
  type UsageCounts,
} from './usage-backfill';

const LOCALES = path.resolve(__dirname, '../../../src/i18n/locales');
const GUILD = '900000000000000001';
const OTHER = '123456789012345678';
const MENUS = new Set(['取得表符/貼圖連結', 'Score this message']);

const legacy = (time: string, command: string) =>
  JSON.stringify({
    level: 30,
    time,
    guildId: GUILD,
    guildName: 'Room',
    eventType: 'INTERACTION_CREATE',
    command,
    user: 'Display Name',
    channel: 'general',
    msg: 'INTERACTION_CREATE',
  });
const current = (time: string, feature: string) =>
  JSON.stringify({
    level: 30,
    time,
    eventType: 'INTERACTION_CREATE',
    kind: 'button',
    feature,
    userId: '555555555555555555',
    channelId: '666666666666666666',
  });

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'usage-backfill-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeLog = (guildId: string, file: string, lines: readonly string[]): void => {
  mkdirSync(path.join(root, guildId), { recursive: true });
  writeFileSync(path.join(root, guildId, file), `${lines.join('\n')}\n`);
};

describe('featureOfLogLine', () => {
  it('uses the feature of current lines', () => {
    expect(featureOfLogLine(JSON.parse(current('t', 'btn:giveaway')), MENUS)).toBe('btn:giveaway');
    expect(featureOfLogLine(JSON.parse(current('t', 'weird')), MENUS)).toBeUndefined();
  });

  it('maps legacy commands to slash commands or context menus', () => {
    const map = (command: string) => featureOfLogLine(JSON.parse(legacy('t', command)), MENUS);
    expect(map('/talk')).toBe('cmd:/talk');
    expect(map('/bug_report')).toBe('cmd:/bug_report');
    expect(map('/取得表符/貼圖連結')).toBe('ctx:取得表符/貼圖連結');
    expect(map('/Score this message')).toBe('ctx:Score this message');
    // A name that cannot be a slash command is a context menu even when renamed since.
    expect(map('/幫這則訊息打分')).toBe('ctx:幫這則訊息打分');
    expect(map('/')).toBeUndefined();
    expect(map('talk')).toBeUndefined();
  });

  it('ignores other events', () => {
    expect(featureOfLogLine({ eventType: 'MESSAGE_DELETE', command: '/talk' }, MENUS)).toBe(
      undefined,
    );
  });
});

describe('loadContextMenuNames', () => {
  it('reads the context-menu display names of every locale', async () => {
    const names = await loadContextMenuNames(LOCALES);
    expect(names.has('取得表情符號/貼圖連結')).toBe(true);
    expect(names.has('Delete bot message')).toBe(true);
    expect(names.has('talk')).toBe(false);
  });

  it('keeps the display names old log lines used before a rename', async () => {
    const names = await loadContextMenuNames(LOCALES);
    expect(names.has('取得表符/貼圖連結')).toBe(true);
    expect(names.has('取得用戶頭像連結')).toBe(true);
  });
});

describe('collectUsage', () => {
  it('counts interactions per guild, Taipei day and feature, without member data', async () => {
    writeLog(GUILD, '2026-10-08.log', [
      legacy('2026-10-08T01:00:00.000Z', '/talk'),
      // 16:30 UTC is already the next day in Taipei.
      legacy('2026-10-08T16:30:00.000Z', '/talk'),
      legacy('2026-10-08T02:00:00.000Z', '/取得表符/貼圖連結'),
      JSON.stringify({ time: '2026-10-08T03:00:00.000Z', eventType: 'MESSAGE_DELETE' }),
      '{"eventType":"INTERACTION_CREATE", broken',
      JSON.stringify({ eventType: 'INTERACTION_CREATE', command: '/talk' }),
      JSON.stringify({ time: '2026-10-08T04:00:00.000Z', eventType: 'INTERACTION_CREATE' }),
    ]);
    writeLog(GUILD, '2026-12-07.log', [current('2026-12-07T05:00:00.000Z', 'btn:giveaway')]);
    writeLog(OTHER, '2026-12-07.log', [current('2026-12-07T05:00:00.000Z', 'cmd:/level detail')]);
    writeLog(GUILD, 'notes.txt', [legacy('2026-10-08T01:00:00.000Z', '/talk')]);
    mkdirSync(path.join(root, 'backup'));

    const { counts, stats } = await collectUsage({
      botLogDir: root,
      timeZone: 'Asia/Taipei',
      contextMenus: MENUS,
    });

    expect(counts).toEqual(
      new Map([
        [OTHER, new Map([['2026-12-07', new Map([['cmd:/level detail', 1]])]])],
        [
          GUILD,
          new Map([
            [
              '2026-10-08',
              new Map([
                ['cmd:/talk', 1],
                ['ctx:取得表符/貼圖連結', 1],
              ]),
            ],
            ['2026-10-09', new Map([['cmd:/talk', 1]])],
            ['2026-12-07', new Map([['btn:giveaway', 1]])],
          ]),
        ],
      ]),
    );
    expect(stats).toEqual({ files: 3, interactions: 6, unmapped: 1, unreadable: 2 });
    expect(JSON.stringify([...counts.values()].map((days) => [...days]))).not.toContain(
      'Display Name',
    );
  });

  it('limits counting to the requested days', async () => {
    writeLog(GUILD, '2026-10-07.log', [legacy('2026-10-07T17:00:00.000Z', '/talk')]);
    writeLog(GUILD, '2026-10-08.log', [legacy('2026-10-08T01:00:00.000Z', '/talk')]);
    writeLog(GUILD, '2026-10-20.log', [legacy('2026-10-20T01:00:00.000Z', '/talk')]);
    const { counts, stats } = await collectUsage({
      botLogDir: root,
      timeZone: 'Asia/Taipei',
      contextMenus: MENUS,
      from: '2026-10-08',
      to: '2026-10-08',
    });
    // The 10-07 file holds a line on 10-08 in Taipei; the 10-20 file is never read.
    expect(counts.get(GUILD)?.get('2026-10-08')?.get('cmd:/talk')).toBe(2);
    expect(stats.files).toBe(2);
  });

  it('fails when the log directory is missing', async () => {
    await expect(
      collectUsage({ botLogDir: path.join(root, 'none'), timeZone: 'UTC', contextMenus: MENUS }),
    ).rejects.toThrow(/ENOENT/);
  });
});

const counts: UsageCounts = new Map([
  [
    GUILD,
    new Map([
      [
        '2026-10-08',
        new Map([
          ['cmd:/talk', 3],
          ['ctx:Score this message', 1],
        ]),
      ],
    ]),
  ],
  [OTHER, new Map([['2026-10-09', new Map([['btn:giveaway', 2]])]])],
]);

describe('rowsOf and describeGuild', () => {
  it('builds interaction rows and a summary', () => {
    expect(rowsOf(counts.get(GUILD)!)).toEqual([
      { day: '2026-10-08', feature: 'cmd:/talk', kind: 'interaction', count: 3 },
      { day: '2026-10-08', feature: 'ctx:Score this message', kind: 'interaction', count: 1 },
    ]);
    expect(describeGuild(GUILD, counts.get(GUILD)!)).toEqual([
      `${GUILD}: 1 day(s) 2026-10-08..2026-10-08, 4 interaction(s), 2 feature(s)`,
      '  cmd:/talk 3, ctx:Score this message 1',
    ]);
  });
});

describe('applyCounts', () => {
  const stdout = () => vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  afterEach(() => vi.restoreAllMocks());

  it('writes each guild through its repository and reports skipped live days', async () => {
    const out = stdout();
    const backfillDaily = vi.fn<UsageRepo['backfillDaily']>(async (_bot, rows) =>
      ok({ written: rows.length, skippedDays: rows.length > 1 ? ['2026-10-08'] : [] }),
    );
    const repoFor = vi.fn(async () => ({ backfillDaily }) as unknown as UsageRepo);
    await expect(applyCounts('bot-1', counts, repoFor)).resolves.toBe(true);
    expect(repoFor.mock.calls).toEqual([[GUILD], [OTHER]]);
    expect(backfillDaily).toHaveBeenCalledWith('bot-1', rowsOf(counts.get(GUILD)!));
    expect(out.mock.calls.map(([line]) => line)).toEqual([
      `${GUILD}: wrote 2 row(s); skipped live day(s) 2026-10-08\n`,
      `${OTHER}: wrote 1 row(s)\n`,
    ]);
  });

  it('reports a failing guild and keeps writing the others', async () => {
    const out = stdout();
    const failure = new DatabaseError({
      code: 'DATABASE_NETWORK',
      messageKey: 'errors:db.network',
      context: { operation: 'test' },
    });
    const backfillDaily = vi
      .fn<UsageRepo['backfillDaily']>()
      .mockResolvedValueOnce(err(failure))
      .mockResolvedValueOnce(ok({ written: 1, skippedDays: [] }));
    const repoFor = async () => ({ backfillDaily }) as unknown as UsageRepo;
    await expect(applyCounts('bot-1', counts, repoFor)).resolves.toBe(false);
    expect(out.mock.calls.map(([line]) => line)).toEqual([
      `${GUILD}: failed (DATABASE_NETWORK); run again\n`,
      `${OTHER}: wrote 1 row(s)\n`,
    ]);
  });
});
