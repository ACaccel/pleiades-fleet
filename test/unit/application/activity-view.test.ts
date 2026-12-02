import { describe, expect, it } from 'vitest';

import { renderActivity, type ActivityView } from '../../../src/application/activity/activity-view';
import type { BoundTranslate } from '../../../src/core/i18n';
import { EMBED_COLORS } from '../../../src/infra/discord/presentation-colors';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  countV2Components,
  v2TextLength,
} from '../../../src/infra/discord/v2';
import {
  cardAccent,
  cardButtonIds,
  cardText,
  textBesideButton,
} from '../../fixtures/discord/v2-card';

const t = ((key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`) as BoundTranslate;

const view = (overrides: Partial<ActivityView> = {}): ActivityView => ({
  title: 'Board games',
  expired_at: Date.UTC(2026, 9, 20),
  participants: ['u1', 'u2'],
  capacity: 10,
  role_id: 'r1',
  creator_id: 'c1',
  ...overrides,
});

describe('renderActivity', () => {
  it('puts each button beside the part it acts on while open', () => {
    const card = renderActivity(view(), t);

    expect(cardButtonIds(card)).toEqual([
      'activity|close',
      'activity|join',
      'activity|leave',
      'activity|rollcall',
    ]);
    expect(textBesideButton(card, 'activity|close')).toContain('replies:activity.line_deadline');
    expect(textBesideButton(card, 'activity|rollcall')).toBe('replies:activity.line_no_attendance');
    expect(cardText(card)).toContain('replies:activity.line_participants:{"count":"2 / 10"}');
    expect(cardText(card)).toContain('<@u1> <@u2>');
    expect(cardText(card)).toContain('<@&r1>');
    expect(cardAccent(card)).toBe(EMBED_COLORS.celebration);
  });

  it('keeps only the roll call once closed, and nothing once cancelled', () => {
    const closed = renderActivity(view({ status: 'closed' }), t);
    expect(cardButtonIds(closed)).toEqual(['activity|rollcall']);
    expect(cardText(closed)).toContain('replies:activity.deadline_passed');
    expect(cardAccent(closed)).toBe(EMBED_COLORS.neutral);

    const cancelled = renderActivity(view({ status: 'cancelled' }), t);
    expect(cardButtonIds(cancelled)).toEqual([]);
    expect(cardText(cancelled)).toContain('replies:activity.footer_cancelled');
  });

  it('shows the latest attendance beside the roll-call button', () => {
    const card = renderActivity(view({ attendance: [{ present: ['u1'], total: 2 }] }), t);
    expect(textBesideButton(card, 'activity|rollcall')).toBe(
      'replies:activity.line_attendance:{"present":1,"total":2}',
    );
  });

  it('says so when nobody has signed up', () => {
    expect(cardText(renderActivity(view({ participants: [] }), t))).toContain(
      'replies:activity.none',
    );
  });

  it('fills the 4000-character budget and degrades to an "N more" line', () => {
    const participants = Array.from({ length: 500 }, (_, i) => `1${String(i).padStart(17, '0')}`);
    const card = renderActivity(
      view({ participants, capacity: 500, description: 'x'.repeat(1000), title: 'y'.repeat(100) }),
      t,
    );

    const text = cardText(card);
    const shown = text.match(/<@1\d{17}>/g) ?? [];
    expect(shown.length).toBeGreaterThan(100);
    expect(shown.length).toBeLessThan(500);
    expect(text).toContain(`replies:activity.and_more:{"count":${String(500 - shown.length)}}`);
    expect(v2TextLength(card)).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components(card)).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
  });
});
