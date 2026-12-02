/** Notification relay card: stage marks, status colors and labels, and V2 limits. */
import { describe, expect, it } from 'vitest';

import { EMBED_COLORS } from '../../../src/infra/discord/presentation-colors';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  countV2Components,
  v2TextLength,
} from '../../../src/infra/discord/v2';
import {
  DELAYED_DELIVERY_THRESHOLD_MS,
  renderNotification,
} from '../../../src/plugins/notification-relay/internal/render';
import {
  NotificationSchema,
  OCCURRED_AT_MAX_SKEW_MS,
  parseNotificationRequest,
  type Notification,
} from '../../../src/plugins/notification-relay/internal/request';
import { echoTranslator } from '../../fixtures/runtime';

const AT = new Date('2026-10-15T08:00:00.000Z');

const base: Notification = { title: 'Deploy b5ffd42', stages: [], status: 'running' };

const before = (ms: number): string => new Date(AT.getTime() - ms).toISOString();

const unix = (iso: string | Date): number => Math.floor(new Date(iso).getTime() / 1000);

/** The card's accent and its text displays: body, details, then the subtext time. */
const render = (
  notification: Notification,
): {
  accent: number | null | undefined;
  texts: string[];
  json: ReturnType<ReturnType<typeof renderNotification>['toJSON']>;
} => {
  const json = renderNotification(notification, echoTranslator(), AT).toJSON();
  const texts = json.components.flatMap((component) =>
    'content' in component ? [component.content] : [],
  );
  return { accent: json.accent_color, texts, json };
};

describe('renderNotification', () => {
  it('marks every stage state and lists stages after the description', () => {
    const { texts } = render({
      ...base,
      description: 'fix(chat): restack messages',
      stages: [
        { label: 'Fetch', state: 'done' },
        { label: 'Build', state: 'running' },
        { label: 'Test', state: 'pending' },
        { label: 'Migrate', state: 'skipped' },
        { label: 'Restart', state: 'failed' },
      ],
    });

    expect(texts[0]).toBe(
      '### Deploy b5ffd42\n\nfix(chat): restack messages\n\n✓ Fetch\n● Build\n○ Test\n– Migrate\n✗ Restart',
    );
    expect(texts.at(-1)).toBe(`-# <t:${unix(AT)}:f>`);
  });

  it.each([
    ['running', EMBED_COLORS.info],
    ['succeeded', EMBED_COLORS.success],
    ['failed', EMBED_COLORS.error],
    ['cancelled', EMBED_COLORS.neutral],
  ] as const)('shows %s through its accent and translated label', (status, color) => {
    const { accent, texts } = render({ ...base, status });

    expect(accent).toBe(color);
    expect(texts[1]).toBe(
      `**replies:notification_relay.status_field** replies:notification_relay.status.${status}`,
    );
  });

  it('links the title, adds the summary, and omits an empty description', () => {
    const { texts } = render({
      ...base,
      title: 'Deploy\nb5ffd42',
      url: 'https://example.com/run/1',
      summary: 'Took 3m 12s',
      description: '',
    });

    // A heading cannot span lines.
    expect(texts[0]).toBe('### [Deploy b5ffd42](https://example.com/run/1)');
    expect(texts[1]?.split('\n')[1]).toBe(
      '**replies:notification_relay.summary_field** Took 3m 12s',
    );
  });

  it('stamps the card with occurredAt and keeps a prompt delivery unmarked', () => {
    for (const occurredAt of [before(DELAYED_DELIVERY_THRESHOLD_MS), before(-60_000)]) {
      const { texts } = render({ ...base, occurredAt });

      expect(texts.at(-1)).toBe(`-# <t:${unix(occurredAt)}:f>`);
      expect(texts[1]?.split('\n')).toHaveLength(1);
    }
  });

  it('marks a delivery later than the threshold with the delivery time', () => {
    const occurredAt = before(DELAYED_DELIVERY_THRESHOLD_MS + 1);
    const { texts } = render({ ...base, occurredAt });

    expect(texts.at(-1)).toBe(`-# <t:${unix(occurredAt)}:f>`);
    expect(texts[1]?.split('\n').at(-1)).toBe(
      `**replies:notification_relay.delayed_field** <t:${unix(AT)}:f>`,
    );
  });

  it('stays within the V2 limits for the largest accepted request', () => {
    const largest = NotificationSchema.parse({
      title: 't'.repeat(256),
      description: 'd'.repeat(3000),
      url: `https://example.com/${'p'.repeat(400)}`,
      stages: Array.from({ length: 10 }, () => ({ label: 'l'.repeat(100), state: 'running' })),
      status: 'failed',
      summary: 's'.repeat(500),
      occurredAt: before(7 * 24 * 60 * 60_000),
    });
    const { texts, json } = render(largest);

    expect(v2TextLength([json])).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(v2TextLength([json])).toBeGreaterThan(V2_MAX_TEXT_LENGTH - 10);
    expect(countV2Components([json])).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
    // Only the description is cut; every stage and the summary survive.
    expect(texts[0]).toMatch(/d…\n\n(● l{100}\n){9}● l{100}$/);
    expect(texts[1]).toContain('s'.repeat(500));
  });
});

describe('NotificationSchema', () => {
  it.each([
    ['an unknown field', { ...base, color: 1 }],
    ['an unknown stage field', { ...base, stages: [{ label: 'a', state: 'done', at: 1 }] }],
    ['an unknown state', { ...base, stages: [{ label: 'a', state: 'queued' }] }],
    ['an unknown status', { ...base, status: 'done' }],
    ['an empty title', { ...base, title: '' }],
    ['eleven stages', { ...base, stages: Array(11).fill({ label: 'a', state: 'done' }) }],
    ['a non-http URL', { ...base, url: 'javascript:alert(1)' }],
    ['a missing stage list', { title: 't', status: 'running' }],
  ])('rejects %s', (_label, body) => {
    expect(NotificationSchema.safeParse(body).success).toBe(false);
  });
});

describe('parseNotificationRequest', () => {
  it.each([
    ['no occurredAt', undefined],
    ['a past occurredAt', before(3 * 60 * 60_000)],
    ['sub-millisecond precision', '2026-10-15T07:59:59.123456Z'],
    ['an occurredAt at the skew allowance', before(-OCCURRED_AT_MAX_SKEW_MS)],
  ])('accepts %s', (_label, occurredAt) => {
    const body = occurredAt === undefined ? base : { ...base, occurredAt };
    const parsed = parseNotificationRequest(body, AT);

    expect(parsed.success && parsed.data).toEqual(body);
  });

  it.each([
    ['a future occurredAt beyond the skew allowance', before(-OCCURRED_AT_MAX_SKEW_MS - 1)],
    ['a time zone offset', '2026-10-15T16:00:00+08:00'],
    ['a date without a time', '2026-10-15'],
    ['an impossible date', '2026-02-30T08:00:00Z'],
    ['free text', 'yesterday'],
    ['a number', AT.getTime()],
  ])('rejects %s', (_label, occurredAt) => {
    const parsed = parseNotificationRequest({ ...base, occurredAt }, AT);

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['occurredAt']);
  });
});
