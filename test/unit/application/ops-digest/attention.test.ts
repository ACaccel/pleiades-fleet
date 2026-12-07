/**
 * Attention items: which problems a bot reports and the status mark each
 * leads to, with error-level log lines folded into one item per bot.
 */
import { describe, expect, it } from 'vitest';

import { attentionItems, botStatus } from '../../../../src/application/ops-digest/attention';
import type { BotDigest, DigestData } from '../../../../src/application/ops-digest/collect';
import type { LogHealth } from '../../../../src/application/ops-digest/log-health';
import { calmKonata, digestFixture, NOW_MS, quietHealth } from '../../../fixtures/ops-digest';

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
