/**
 * Unit tests for the CWA significant-earthquake-report path: payload
 * parsing against a trimmed real response, the HTTP request shape, the
 * V2 card, the per-guild fan-out, and the poller's cursor, ordering and
 * error tolerance. The plugin's lifecycle wiring is covered in
 * `earthquake-plugin.test.ts`.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChannelType, MessageFlags } from 'discord.js';

import fixture from '../../fixtures/earthquake/cwa-e-a0015-001.json';
import type { GuildSettingsRuntime, GuildSettingsSnapshot } from '../../../src/core/guild-settings';
import { createDefaultTranslator, type Translator } from '../../../src/core/i18n';
import type { Logger } from '../../../src/core/logger';
import { HttpError, fetchJson } from '../../../src/infra/http';
import type * as Http from '../../../src/infra/http';
import {
  EARTHQUAKE_REPORT_COLORS,
  EMBED_COLORS,
} from '../../../src/infra/discord/presentation-colors';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  countV2Components,
  v2TextLength,
} from '../../../src/infra/discord/v2';
import {
  broadcastEarthquakeReport,
  createReportPoller,
  fetchSignificantReports,
  startReportPolling,
  type ParsedReports,
} from '../../../src/plugins/earthquake/internal';
import {
  parseReportPayload,
  type CwaReport,
} from '../../../src/plugins/earthquake/internal/cwa-report';
import {
  buildReportCard,
  intensityRank,
  summariseCountyIntensities,
} from '../../../src/plugins/earthquake/internal/report-card';
import { downloadReportImage } from '../../../src/plugins/earthquake/internal/report-image';
import { buildFakeClient } from '../../fixtures/discord/client-builder';

/** The PNG signature followed by filler: enough to pass the image sniff. */
const PNG_BYTES = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(16)]);

let translator: Translator;

beforeAll(async () => {
  translator = await createDefaultTranslator({
    localesDir: 'src/i18n/locales',
    fallbackLocale: 'en',
  });
});

vi.mock('../../../src/infra/http', async (importOriginal) => {
  const actual = await importOriginal<typeof Http>();
  return { ...actual, fetchJson: vi.fn(actual.fetchJson) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const makeLogger = (): {
  logger: Logger;
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
} => {
  const info = vi.fn();
  const warn = vi.fn();
  const error = vi.fn();
  const logger = {
    info,
    warn,
    error,
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  } as unknown as Logger;
  return { logger, info, warn, error };
};

/** A deep copy of the fixture's raw entries, safe to mutate per test. */
const rawEntries = (): Record<string, unknown>[] =>
  structuredClone(fixture.records.Earthquake) as unknown as Record<string, unknown>[];

const payloadWith = (entries: unknown[]): unknown => ({
  ...fixture,
  records: { ...fixture.records, Earthquake: entries },
});

const report = (number: number, overrides: Partial<CwaReport> = {}): CwaReport => ({
  number,
  color: undefined,
  content: `report ${number}`,
  imageUrl: undefined,
  webUrl: undefined,
  originTimeMs: Date.parse('2026-09-22T05:16:13+08:00'),
  magnitude: 4.2,
  depthKm: 7.5,
  epicenter: 'somewhere',
  areas: [],
  ...overrides,
});

const batch = (...numbers: number[]): ParsedReports => ({
  reports: numbers.map((n) => report(n)),
  rejected: [],
});

describe('parseReportPayload', () => {
  it('parses every report in a real response', () => {
    const { reports, rejected } = parseReportPayload(fixture);

    expect(rejected).toEqual([]);
    expect(reports.map((r) => r.number)).toEqual([115064, 115063]);
    const [newest] = reports;
    expect(newest).toMatchObject({
      number: 115064,
      magnitude: 4.2,
      depthKm: 7.5,
      originTimeMs: Date.parse('2026-09-21T21:16:13Z'),
      webUrl: 'https://scweb.cwa.gov.tw/zh-tw/earthquake/details/2026064',
      imageUrl: expect.stringMatching(/^https:\/\/scweb\.cwa\.gov\.tw\/.+\.png$/),
    });
    expect(newest?.areas.length).toBeGreaterThan(0);
  });

  it('skips a malformed report and keeps the rest', () => {
    const entries = rawEntries();
    delete (entries[0] as { EarthquakeInfo?: unknown }).EarthquakeInfo;

    const { reports, rejected } = parseReportPayload(payloadWith(entries));

    expect(reports.map((r) => r.number)).toEqual([115063]);
    expect(rejected).toEqual([
      expect.objectContaining({ index: 0, number: 115064, paths: ['EarthquakeInfo'] }),
    ]);
  });

  it('ignores unknown fields and drops an unusable link instead of the report', () => {
    const entries = rawEntries();
    Object.assign(entries[0] as object, { Web: 'javascript:alert(1)', SomethingNew: { a: 1 } });

    const [parsed] = parseReportPayload(payloadWith(entries)).reports;

    expect(parsed?.number).toBe(115064);
    expect(parsed?.webUrl).toBeUndefined();
  });

  it('reads a bare timestamp as Taiwan time, not host-local time', () => {
    const entries = rawEntries();
    const info = (entries[0] as { EarthquakeInfo: { OriginTime: string } }).EarthquakeInfo;
    info.OriginTime = '2026-09-22 05:16:13';

    const [parsed] = parseReportPayload(payloadWith(entries)).reports;

    expect(parsed?.originTimeMs).toBe(Date.parse('2026-09-22T05:16:13+08:00'));
  });

  it('throws when the envelope carries no report list', () => {
    expect(() => parseReportPayload({ success: 'true', result: {} })).toThrow();
    expect(() => parseReportPayload('Authorization key is not correct.')).toThrow();
  });
});

describe('fetchSignificantReports', () => {
  it('requests the newest reports with the key as a query parameter', async () => {
    const get = vi.mocked(fetchJson).mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      url: 'https://opendata.cwa.gov.tw/api/v1/rest/datastore/E-A0015-001',
      body: fixture,
    });

    const { reports } = await fetchSignificantReports('cwa-test-key');

    expect(reports).toHaveLength(2);
    const [url, options] = get.mock.calls[0] ?? [];
    expect(url).toBe('https://opendata.cwa.gov.tw/api/v1/rest/datastore/E-A0015-001');
    const query = options?.query as { Authorization?: string; limit?: number } | undefined;
    expect(query?.Authorization).toBe('cwa-test-key');
    expect(query?.limit).toBeGreaterThan(0);
  });

  it('propagates an HTTP failure such as a rejected key', async () => {
    vi.mocked(fetchJson).mockRejectedValueOnce(
      new HttpError('opendata.cwa.gov.tw/api answered HTTP 401', {
        code: 'ERR_HTTP_STATUS',
        status: 401,
      }),
    );

    await expect(fetchSignificantReports('bad-key')).rejects.toThrow(/401/);
  });
});

describe('intensity summary', () => {
  it('ranks the split levels between their neighbours', () => {
    const labels = ['4級', '5弱', '5強', '6弱', '6強', '7級'];
    const ranks = labels.map(intensityRank);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(new Set(ranks).size).toBe(labels.length);
    expect(intensityRank('unknown')).toBeLessThan(intensityRank('0級'));
  });

  it('keeps each county once at its strongest level, strongest first', () => {
    const [parsed] = parseReportPayload(fixture).reports;

    const summary = summariseCountyIntensities(parsed?.areas ?? []);

    // Summary rows join several counties; every one of them is listed.
    expect(summary.map((s) => s.county)).toEqual([
      '臺南市',
      '嘉義縣',
      '高雄市',
      '嘉義市',
      '雲林縣',
      '臺東縣',
      '南投縣',
      '花蓮縣',
      '彰化縣',
    ]);
    expect(summary[0]).toEqual({ county: '臺南市', intensity: '4級' });
    expect(new Set(summary.map((s) => s.county)).size).toBe(summary.length);
  });

  it('upgrades a county seen at a weaker level elsewhere in the report', () => {
    const summary = summariseCountyIntensities([
      { county: 'A、B', intensity: '3級' },
      { county: 'B', intensity: '5強' },
      { county: 'C', intensity: '5弱' },
    ]);

    expect(summary).toEqual([
      { county: 'B', intensity: '5強' },
      { county: 'C', intensity: '5弱' },
      { county: 'A', intensity: '3級' },
    ]);
  });
});

describe('buildReportCard', () => {
  interface CardJson {
    readonly type: number;
    readonly accent_color?: number | null;
    readonly components: readonly {
      readonly type: number;
      readonly content?: string;
      readonly items?: readonly { readonly media: { readonly url: string } }[];
    }[];
  }
  const render = (input: CwaReport, imageName?: string): { json: CardJson; text: string } => {
    const json = buildReportCard(input, translator, imageName).toJSON() as unknown as CardJson;
    const text = json.components.map((component) => component.content ?? '').join('\n');
    return { json, text };
  };
  const gallery = (json: CardJson) => json.components.find((component) => component.items);
  const intensityList = (text: string): string[] => {
    const lines = text.split('\n');
    const start = lines.indexOf('**Maximum intensity by county**');
    return start < 0 ? [] : lines.slice(start + 1, -1);
  };

  it('renders the report with translated labels and upstream data', () => {
    const [parsed] = parseReportPayload(fixture).reports;
    const { json, text } = render(parsed as CwaReport, 'earthquake-report.png');
    const unixSeconds = Math.floor(Date.parse('2026-09-22T05:16:13+08:00') / 1000);

    expect(text).toContain(`## [Earthquake report No. 115064](${String(parsed?.webUrl)})`);
    expect(text).toContain(String(parsed?.content));
    // The uploaded copy is shown; Discord cannot load the CWA's own URL.
    expect(gallery(json)?.items?.[0]?.media.url).toBe('attachment://earthquake-report.png');
    expect(json.accent_color).toBe(EARTHQUAKE_REPORT_COLORS.green);
    expect(text).toMatch(/-# .*Central Weather Administration/);
    expect(text).toContain('### Magnitude (ML) 4.2 · Depth 7.5 km');
    expect(text).toContain(`**Origin time** <t:${unixSeconds}:F> (<t:${unixSeconds}:R>)`);
    // Runs of padding spaces in the upstream location are collapsed.
    expect(text.split('\n').find((line) => line.startsWith('**Epicenter**'))).not.toMatch(/ {2}/);
    expect(intensityList(text)[0]).toBe('**4級** 臺南市');
  });

  it('groups counties by intensity level, strongest first', () => {
    const { text } = render(
      report(1, {
        areas: [
          { county: 'A', intensity: '3級' },
          { county: 'B', intensity: '5強' },
          { county: 'C', intensity: '3級' },
        ],
      }),
    );

    expect(intensityList(text)).toEqual(['**5強** B', '**3級** A, C']);
  });

  it('shows no picture without an uploaded image', () => {
    const { json } = render(report(1, { imageUrl: 'https://scweb.cwa.gov.tw/map.png' }));

    expect(gallery(json)).toBeUndefined();
  });

  it('falls back to the info colour and omits optional parts', () => {
    const { json, text } = render(report(1, { color: 'purple' }));

    expect(json.accent_color).toBe(EMBED_COLORS.info);
    expect(text).toContain('## Earthquake report No. 1\n');
    expect(gallery(json)).toBeUndefined();
    expect(intensityList(text)).toEqual([]);
  });

  it('drops whole levels from the weak end and counts their counties', () => {
    // Ten levels of forty long names each: every level is one ~900-character line.
    const areas = Array.from({ length: 400 }, (_, i) => ({
      county: `County number ${String(i).padStart(3, '0')} xx`,
      intensity: `${9 - Math.floor(i / 40)}級`,
    }));
    const { json, text } = render(report(1, { areas }));
    const lines = intensityList(text);
    const listed = lines.length - 1;

    expect(listed).toBeGreaterThan(1);
    expect(lines[0]).toMatch(/^\*\*9級\*\* /);
    expect(lines.at(-1)).toBe(`...and ${400 - listed * 40} more`);
    expect(v2TextLength([json])).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
  });

  it('keeps an oversized report within the V2 limits', () => {
    const areas = Array.from({ length: 50 }, (_, i) => ({ county: `C${i}`, intensity: '2級' }));
    const { json } = render(
      report(1, {
        content: 'x'.repeat(10_000),
        epicenter: 'y'.repeat(5_000),
        areas,
      }),
      'earthquake-report.png',
    );

    expect(v2TextLength([json])).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components([json])).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
  });
});

describe('downloadReportImage', () => {
  it('returns the bytes under a name matching their type', async () => {
    const fetchBytes = vi.fn(async () => PNG_BYTES);

    const result = await downloadReportImage('https://scweb.cwa.gov.tw/a_H.png', fetchBytes);

    expect(result).toEqual({
      ok: true,
      image: { name: 'earthquake-report.png', bytes: PNG_BYTES },
    });
    expect(fetchBytes).toHaveBeenCalledExactlyOnceWith(
      'https://scweb.cwa.gov.tw/a_H.png',
      expect.any(Number),
    );
  });

  it.each([
    'http://scweb.cwa.gov.tw/a.png',
    'https://example.com/a.png',
    'https://evilcwa.gov.tw/a.png',
    'https://cwa.gov.tw.example.com/a.png',
    'not a url',
  ])('never fetches %s', async (url) => {
    const fetchBytes = vi.fn(async () => PNG_BYTES);

    await expect(downloadReportImage(url, fetchBytes)).resolves.toEqual({
      ok: false,
      reason: 'untrusted_url',
    });
    expect(fetchBytes).not.toHaveBeenCalled();
  });

  it('reports a failed download with its cause', async () => {
    const cause = new Error('ETIMEDOUT');

    const result = await downloadReportImage('https://scweb.cwa.gov.tw/a.png', async () => {
      throw cause;
    });

    expect(result).toEqual({ ok: false, reason: 'download_failed', cause });
  });

  it('rejects bytes that are not an image', async () => {
    const result = await downloadReportImage('https://scweb.cwa.gov.tw/a.png', async () =>
      Buffer.from('<html>blocked</html>'),
    );

    expect(result).toEqual({ ok: false, reason: 'not_an_image' });
  });
});

describe('broadcastEarthquakeReport', () => {
  interface SentPayload {
    readonly components: readonly { toJSON(): unknown }[];
    readonly files?: readonly { readonly name: string; readonly attachment: unknown }[];
  }

  /** Guilds that opted into reports, each with its report channel's `send`. */
  const harness = (sends: Readonly<Record<string, ReturnType<typeof vi.fn>>>, others: string[]) => {
    const guildIds = [...Object.keys(sends), ...others];
    const guild = (id: string) => ({
      id,
      channels: {
        fetch: async () =>
          sends[id] === undefined
            ? null
            : {
                id: `channel-${id}`,
                guildId: id,
                type: ChannelType.GuildText,
                isSendable: () => true,
                permissionsFor: () => ({ has: () => true }),
                send: sends[id],
              },
      },
      members: { me: {}, fetchMe: async () => ({}) },
    });
    const snapshots = new Map(
      guildIds.map((id) => [
        id,
        {
          settings: {
            earthquake: {
              alertsEnabled: false,
              reportsEnabled: sends[id] !== undefined,
              channelId: sends[id] === undefined ? null : `channel-${id}`,
              roleId: null,
            },
          },
        } as unknown as GuildSettingsSnapshot,
      ]),
    );
    const settings: GuildSettingsRuntime = {
      get: (guildId) => snapshots.get(guildId),
      isEnabled: () => false,
    };
    const client = buildFakeClient({
      guilds: { cache: new Map(guildIds.map((id) => [id, guild(id)])) },
    });
    return { client, settings };
  };

  it('posts to every guild that opted into reports, without pinging', async () => {
    const send = vi.fn(async () => undefined);
    const { client, settings } = harness({ a: send, b: send }, ['none']);
    const { logger } = makeLogger();
    const usage = { record: vi.fn(), recordMessage: vi.fn() };

    await broadcastEarthquakeReport(client, report(7), translator, logger, settings, usage);

    // One card per guild and no plain-text line: a report never pings.
    expect(send).toHaveBeenCalledTimes(2);
    expect(usage.record.mock.calls).toHaveLength(2);
    expect(usage.record.mock.calls).toEqual(
      expect.arrayContaining([
        ['a', 'earthquake:report'],
        ['b', 'earthquake:report'],
      ]),
    );
    expect(send).toHaveBeenCalledWith({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
      components: [expect.anything()],
    });
  });

  it('uploads the report map with the card', async () => {
    const send = vi.fn(async () => undefined);
    const { client, settings } = harness({ a: send, b: send }, []);
    const { logger, warn } = makeLogger();
    const fetchImage = vi.fn(async () => PNG_BYTES);
    const withImage = report(7, { imageUrl: 'https://scweb.cwa.gov.tw/webdata/map_H.png' });

    await broadcastEarthquakeReport(
      client,
      withImage,
      translator,
      logger,
      settings,
      undefined,
      fetchImage,
    );

    // One download serves every guild.
    expect(fetchImage).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
    const payload = (send.mock.calls as unknown as [SentPayload][])[0]?.[0];
    expect(payload?.files).toHaveLength(1);
    expect(payload?.files?.[0]?.name).toBe('earthquake-report.png');
    expect(payload?.files?.[0]?.attachment).toBe(PNG_BYTES);
    expect(JSON.stringify(payload?.components[0]?.toJSON())).toContain(
      'attachment://earthquake-report.png',
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('posts without the map when its download fails', async () => {
    const send = vi.fn(async () => undefined);
    const { client, settings } = harness({ a: send }, []);
    const { logger, warn } = makeLogger();
    const fetchImage = vi.fn(async () => {
      throw new Error('timeout');
    });
    const withImage = report(7, { imageUrl: 'https://scweb.cwa.gov.tw/webdata/map_H.png' });

    await broadcastEarthquakeReport(
      client,
      withImage,
      translator,
      logger,
      settings,
      undefined,
      fetchImage,
    );

    const payload = (send.mock.calls as unknown as [SentPayload][])[0]?.[0];
    expect(send).toHaveBeenCalledOnce();
    expect(payload?.files).toBeUndefined();
    expect(JSON.stringify(payload?.components[0]?.toJSON())).not.toContain('attachment://');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ report: 7, reason: 'download_failed' }),
      expect.any(String),
    );
  });

  it('posts nothing without server settings', async () => {
    const send = vi.fn(async () => undefined);
    const { client } = harness({ a: send }, []);
    const { logger } = makeLogger();

    await broadcastEarthquakeReport(client, report(7), translator, logger, undefined);

    expect(send).not.toHaveBeenCalled();
  });

  it('isolates a per-guild failure', async () => {
    const sendOk = vi.fn(async () => undefined);
    const sendBad = vi.fn(async () => {
      throw new Error('Missing Permissions');
    });
    const { client, settings } = harness({ bad: sendBad, good: sendOk }, []);
    const { logger, error } = makeLogger();
    const usage = { record: vi.fn(), recordMessage: vi.fn() };

    await expect(
      broadcastEarthquakeReport(client, report(7), translator, logger, settings, usage),
    ).resolves.toBeUndefined();
    expect(sendOk).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    expect(usage.record).toHaveBeenCalledExactlyOnceWith('good', 'earthquake:report');
  });
});

describe('createReportPoller', () => {
  const setup = (...answers: (ParsedReports | Error)[]) => {
    const fetchReports = vi.fn(async () => {
      const next = answers.shift();
      if (next === undefined) throw new Error('no scripted answer');
      if (next instanceof Error) throw next;
      return next;
    });
    const publish = vi.fn(async (_report: CwaReport) => undefined);
    const log = makeLogger();
    const poller = createReportPoller({ fetchReports, publish, logger: log.logger });
    const published = (): number[] => publish.mock.calls.map(([r]) => r.number);
    return { poller, publish, published, ...log };
  };

  it('seeds from the newest report on the first poll without posting', async () => {
    const { poller, published } = setup(batch(115063, 115064), batch(115063, 115064));

    await poller.poll();
    await poller.poll();

    expect(published()).toEqual([]);
  });

  it('posts only newer reports, oldest first, once each', async () => {
    const { poller, published } = setup(
      batch(115062, 115063),
      batch(115065, 115064, 115063),
      batch(115065, 115064),
    );

    await poller.poll();
    await poller.poll();
    await poller.poll();

    expect(published()).toEqual([115064, 115065]);
  });

  it('seeds from a parsed report on the CWA fixture', async () => {
    const parsed = parseReportPayload(fixture);
    const older: ParsedReports = { reports: parsed.reports.slice(1), rejected: [] };
    const { poller, published } = setup(older, parsed);

    await poller.poll();
    await poller.poll();

    expect(published()).toEqual([115064]);
  });

  it('does not seed from an empty answer', async () => {
    const { poller, published } = setup(batch(), batch(10), batch(10, 11));

    await poller.poll();
    await poller.poll();
    await poller.poll();

    expect(published()).toEqual([11]);
  });

  it('retries after a failure and logs a repeated failure once', async () => {
    const unauthorised = (): Error =>
      new HttpError('opendata.cwa.gov.tw/api answered HTTP 401', {
        code: 'ERR_HTTP_STATUS',
        status: 401,
      });
    const { poller, published, warn, info } = setup(
      unauthorised(),
      unauthorised(),
      unauthorised(),
      batch(5),
      batch(5, 6),
    );

    for (let i = 0; i < 5; i += 1) await poller.poll();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ failure: 'HTTP 401' });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ failure: 'HTTP 401' }),
      expect.stringMatching(/recovered/),
    );
    expect(published()).toEqual([6]);
  });

  it.each([
    ['a status code', Object.assign(new Error('x'), { status: 503 }), 'HTTP 503'],
    [
      'a response that does not parse',
      Object.assign(new Error('x'), { name: 'ZodError' }),
      'invalid response body',
    ],
    ['a socket error code', Object.assign(new Error('x'), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['a plain error', new RangeError('x'), 'RangeError'],
  ])('names a failure by %s', async (_name, failure, description) => {
    const { poller, warn } = setup(failure);
    await poller.poll();
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ failure: description });
  });

  it('describes a thrown non-error value as an unknown failure', async () => {
    const fetchReports = vi.fn(async () => Promise.reject('plain text'));
    const log = makeLogger();
    const poller = createReportPoller({
      fetchReports,
      publish: vi.fn(),
      logger: log.logger,
    });
    await poller.poll();
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({ failure: 'unknown error' });
  });

  it('logs a different failure again and a malformed report again after it cleared', async () => {
    const rejected: ParsedReports = {
      reports: [report(5)],
      rejected: [{ index: 1, number: 4, paths: ['EarthquakeInfo'] }],
    };
    const { poller, warn } = setup(
      Object.assign(new Error('x'), { status: 500 }),
      Object.assign(new Error('x'), { status: 502 }),
      rejected,
      batch(5),
      rejected,
    );
    for (let i = 0; i < 5; i += 1) await poller.poll();
    expect(warn.mock.calls.map((call) => (call[0] as { failure?: string }).failure)).toEqual([
      'HTTP 500',
      'HTTP 502',
      undefined,
      undefined,
    ]);
  });

  it('logs a malformed report once while it stays in the window', async () => {
    const withRejected: ParsedReports = {
      reports: [report(5)],
      rejected: [{ index: 1, number: 4, paths: ['EarthquakeInfo'] }],
    };
    const { poller, warn } = setup(withRejected, withRejected, withRejected);

    await poller.poll();
    await poller.poll();
    await poller.poll();

    expect(warn).toHaveBeenCalledOnce();
  });

  it('keeps going when a publish throws', async () => {
    const { poller, publish, published, error } = setup(batch(1), batch(1, 2, 3));
    publish.mockRejectedValueOnce(new Error('boom'));

    await poller.poll();
    await expect(poller.poll()).resolves.toBeUndefined();

    expect(published()).toEqual([2, 3]);
    expect(error).toHaveBeenCalledOnce();
  });
});

describe('startReportPolling', () => {
  it('polls immediately, then once per interval after each poll settles', async () => {
    vi.useFakeTimers();
    const poll = vi.fn(async () => undefined);
    const { logger } = makeLogger();

    const handle = startReportPolling({ poll }, 60_000, logger);
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(2);
    handle.stop();
  });

  it('keeps the loop alive when a poll throws', async () => {
    vi.useFakeTimers();
    const poll = vi.fn(async () => {
      throw new Error('unexpected');
    });
    const { logger, error } = makeLogger();

    const handle = startReportPolling({ poll }, 60_000, logger);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(poll).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalled();
    handle.stop();
  });

  it('leaves no timer behind after stop, even mid-poll', async () => {
    vi.useFakeTimers();
    let release: () => void = () => undefined;
    const poll = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { logger } = makeLogger();

    const handle = startReportPolling({ poll }, 60_000, logger);
    handle.stop();
    release();
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(poll).toHaveBeenCalledTimes(1);
  });
});
