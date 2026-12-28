/**
 * Attention items: which problems a bot reports and the status mark each
 * leads to, with error-level log lines folded into one item per bot.
 */
import { describe, expect, it } from 'vitest';

import {
  attentionItems,
  botStatus,
  isFailingPreviewSource,
  PREVIEW_SOURCE_MIN_ASKED,
} from '../../../../src/application/ops-digest/attention';
import type { BotDigest, DigestData } from '../../../../src/application/ops-digest/collect';
import type { LogHealth } from '../../../../src/application/ops-digest/log-health';
import {
  calmKonata,
  digestFixture,
  NOW_MS,
  previewSource,
  quietHealth,
} from '../../../fixtures/ops-digest';

const withHealth = (health: Partial<LogHealth>, name = 'konata'): BotDigest => ({
  ...calmKonata,
  name,
  health: { status: 'available', health: quietHealth(health) },
});

const itemsOf = (...bots: BotDigest[]) =>
  attentionItems({ ...digestFixture('daily'), bots, guilds: [] } as DigestData);

describe('error log item', () => {
  it('lists the error count with the top three components, once per bot', () => {
    const bot = withHealth({
      errors: 870,
      errorSources: [
        { source: 'social-feed', count: 856 },
        { source: 'earthquake', count: 8 },
        { source: 'llm', count: 4 },
        { source: 'db', count: 2 },
      ],
    });
    expect(
      itemsOf(bot, withHealth({ errors: 1, errorSources: [{ source: 'x', count: 1 }] }, 'b')),
    ).toEqual([
      {
        kind: 'error_logs',
        bot: 'konata',
        count: 870,
        sources: [
          { source: 'social-feed', count: 856 },
          { source: 'earthquake', count: 8 },
          { source: 'llm', count: 4 },
        ],
      },
      { kind: 'error_logs', bot: 'b', count: 1, sources: [{ source: 'x', count: 1 }] },
    ]);
  });

  it('leaves out the errors the handler item already lists', () => {
    const bot = withHealth({
      errors: 5,
      errorSources: [
        { source: 'router', count: 3 },
        { source: 'social-feed', count: 2 },
      ],
      handlerErrors: [
        { feature: 'cmd:/talk', traceId: 'a' },
        { feature: 'cmd:/talk', traceId: 'b' },
      ],
    });
    expect(itemsOf(bot).map((item) => item.kind)).toEqual(['handler_errors', 'error_logs']);
    expect(itemsOf(bot)[1]).toMatchObject({
      count: 3,
      sources: [
        { source: 'social-feed', count: 2 },
        { source: 'router', count: 1 },
      ],
    });
  });

  it('adds nothing when handler errors are the only errors', () => {
    const bot = withHealth({
      errors: 1,
      errorSources: [{ source: 'router', count: 1 }],
      handlerErrors: [{ feature: 'cmd:/talk', traceId: 'a' }],
    });
    expect(itemsOf(bot).map((item) => item.kind)).toEqual(['handler_errors']);
  });

  it('adds nothing for a quiet bot or one without readable logs', () => {
    const off: BotDigest = {
      ...calmKonata,
      health: { status: 'unavailable', reason: 'logs_off' },
    };
    expect(itemsOf(withHealth({}), off)).toEqual([]);
  });
});

describe('botStatus', () => {
  it('warns for error-level lines only', () => {
    const bot = withHealth({ errors: 2, errorSources: [{ source: 'social-feed', count: 2 }] });
    expect(botStatus(bot, NOW_MS)).toBe('warning');
  });

  it('keeps failed for restarts and plugins, and ok for a quiet bot', () => {
    const crashed = withHealth({
      errors: 1,
      errorSources: [{ source: 'x', count: 1 }],
      restarts: { deploy: 0, unexpected: 1 },
    });
    expect(botStatus(crashed, NOW_MS)).toBe('failed');
    expect(botStatus(withHealth({ warnings: 9 }), NOW_MS)).toBe('ok');
  });
});

describe('preview source items', () => {
  const dead = { video: 0, image: 0, weakImage: 0, text: 0 };

  it('names the hosts of a source that gave nothing usable or mostly failed', () => {
    const bot = withHealth({
      previewSources: [
        previewSource({ host: 'good.example' }),
        previewSource({ host: 'empty.example', ...dead, unusable: 10 }),
        previewSource({ host: 'slow.example', asked: 10, video: 5, image: 0, text: 0, failed: 5 }),
        previewSource({ provider: 'instagram', host: 'ig.example' }),
      ],
    });
    expect(itemsOf(bot)).toEqual([
      {
        kind: 'preview_source_failing',
        bot: 'konata',
        provider: 'threads',
        hosts: ['empty.example', 'slow.example'],
      },
    ]);
    expect(botStatus(bot, NOW_MS)).toBe('warning');
  });

  it('reports a source as down, once, when no host gave a usable answer', () => {
    const bot = withHealth({
      previewSources: [
        previewSource({ host: 'a.example', ...dead, failed: 10 }),
        previewSource({ host: 'b.example', asked: 0, ...dead, unusable: 0, benched: 7 }),
        previewSource({ provider: 'twitter', host: 'x.example' }),
      ],
    });
    expect(itemsOf(bot)).toEqual([
      { kind: 'preview_platform_down', bot: 'konata', provider: 'threads' },
    ]);
    expect(botStatus(bot, NOW_MS)).toBe('failed');
  });

  it('judges nothing below the minimum number of probes', () => {
    const few = PREVIEW_SOURCE_MIN_ASKED - 1;
    const bot = withHealth({
      previewSources: [previewSource({ asked: few, ...dead, unusable: 0, failed: few })],
    });
    expect(itemsOf(bot)).toEqual([]);
    expect(botStatus(bot, NOW_MS)).toBe('ok');
  });

  it('keeps a host with fewer than half its probes unanswered', () => {
    expect(isFailingPreviewSource(previewSource({ asked: 10, failed: 4 }))).toBe(false);
    expect(isFailingPreviewSource(previewSource({ asked: 10, failed: 5 }))).toBe(true);
  });
});
