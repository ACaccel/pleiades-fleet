/** Notification relay card: stage marks, tone colors, fields, the source, and V2 limits. */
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
  FIELDS_TEXT_LIMIT,
  NotificationSchema,
  OCCURRED_AT_MAX_SKEW_MS,
  parseNotificationRequest,
  type Notification,
} from '../../../src/plugins/notification-relay/internal/request';
import { echoTranslator } from '../../fixtures/runtime';

const AT = new Date('2026-10-15T08:00:00.000Z');

const base: Notification = { title: 'Deploy b5ffd42' };

const before = (ms: number): string => new Date(AT.getTime() - ms).toISOString();

const unix = (iso: string | Date): number => Math.floor(new Date(iso).getTime() / 1000);

/** The card's accent and its text displays: body, details when there are any, then the subtext. */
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
    [undefined, EMBED_COLORS.neutral],
    ['neutral', EMBED_COLORS.neutral],
    ['info', EMBED_COLORS.info],
    ['success', EMBED_COLORS.success],
    ['warning', EMBED_COLORS.warning],
    ['danger', EMBED_COLORS.error],
  ] as const)('shows the %s tone through the accent alone', (tone, color) => {
    const { accent, texts } = render(tone === undefined ? base : { ...base, tone });

    expect(accent).toBe(color);
    // A card without fields has no details block: the body, then the time.
    expect(texts).toEqual(['### Deploy b5ffd42', `-# <t:${unix(AT)}:f>`]);
  });

  it('links the title, lists the fields in order, and omits an empty description', () => {
    const { texts } = render({
      ...base,
      title: 'Deploy\nb5ffd42',
      url: 'https://example.com/run/1',
      fields: [
        { label: 'Status', value: 'Succeeded' },
        { label: 'What\nto do', value: 'Nothing.\nIt is **done**.' },
      ],
      description: '',
    });

    // A heading cannot span lines, and neither can a label; a value keeps its own.
    expect(texts[0]).toBe('### [Deploy b5ffd42](https://example.com/run/1)');
    expect(texts[1]).toBe('**Status** Succeeded\n**What to do** Nothing.\nIt is **done**.');
  });

  it('names the source before the time', () => {
    const { texts } = render({ ...base, source: 'build\nserver' });

    expect(texts.at(-1)).toBe(`-# build server · <t:${unix(AT)}:f>`);
  });

  it('stamps the card with occurredAt and keeps a prompt delivery unmarked', () => {
    for (const occurredAt of [before(DELAYED_DELIVERY_THRESHOLD_MS), before(-60_000)]) {
      const { texts } = render({ ...base, occurredAt });

      expect(texts).toHaveLength(2);
      expect(texts.at(-1)).toBe(`-# <t:${unix(occurredAt)}:f>`);
    }
  });

  it('marks a delivery later than the threshold with the delivery time', () => {
    const occurredAt = before(DELAYED_DELIVERY_THRESHOLD_MS + 1);
    const { texts } = render({ ...base, occurredAt });

    expect(texts.at(-1)).toBe(`-# <t:${unix(occurredAt)}:f>`);
    expect(texts[1]).toBe(`**replies:notification_relay.delayed_field** <t:${unix(AT)}:f>`);
  });

  it('stays within the V2 limits for the largest accepted request', () => {
    const largest = NotificationSchema.parse({
      title: 't'.repeat(256),
      description: 'd'.repeat(3000),
      url: `https://example.com/${'p'.repeat(400)}`,
      stages: Array.from({ length: 10 }, () => ({ label: 'l'.repeat(100), state: 'running' })),
      source: 'o'.repeat(64),
      tone: 'danger',
      fields: [
        { label: 'a'.repeat(64), value: 's'.repeat(500) },
        { label: 'b'.repeat(64), value: 's'.repeat(500) },
        { label: 'c'.repeat(64), value: 's'.repeat(FIELDS_TEXT_LIMIT - 3 * 64 - 1000) },
      ],
      occurredAt: before(7 * 24 * 60 * 60_000),
    });
    const { texts, json } = render(largest);

    expect(v2TextLength([json])).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(v2TextLength([json])).toBeGreaterThan(V2_MAX_TEXT_LENGTH - 10);
    expect(countV2Components([json])).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
    // Only the description is cut; every stage and field survive.
    expect(texts[0]).toMatch(/d…\n\n(● l{100}\n){9}● l{100}$/);
    expect(texts[1]).toContain('s'.repeat(500));
  });
});

describe('NotificationSchema', () => {
  it.each([
    ['an unknown field', { ...base, color: 1 }],
    ['an unknown stage field', { ...base, stages: [{ label: 'a', state: 'done', at: 1 }] }],
    ['an unknown state', { ...base, stages: [{ label: 'a', state: 'queued' }] }],
    ['an unknown tone', { ...base, tone: 'critical' }],
    ['a status, which the caller words itself', { ...base, status: 'running' }],
    ['an unknown field property', { ...base, fields: [{ label: 'a', value: 'b', inline: true }] }],
    ['an empty field value', { ...base, fields: [{ label: 'a', value: '' }] }],
    ['nine fields', { ...base, fields: Array(9).fill({ label: 'a', value: 'b' }) }],
    [
      'fields longer together than the card can hold',
      { ...base, fields: Array(4).fill({ label: 'a', value: 'v'.repeat(400) }) },
    ],
    ['an empty source', { ...base, source: '' }],
    ['a replyTo that is not a key', { ...base, replyTo: 'a b' }],
    ['an empty title', { ...base, title: '' }],
    ['eleven stages', { ...base, stages: Array(11).fill({ label: 'a', state: 'done' }) }],
    ['a non-http URL', { ...base, url: 'javascript:alert(1)' }],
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
