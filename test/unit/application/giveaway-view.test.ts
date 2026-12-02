import { ButtonStyle } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { renderGiveaway, type GiveawayView } from '../../../src/application/giveaway/giveaway-view';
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

const view: GiveawayView = {
  prize: 'Nitro',
  prize_owner_id: 'owner',
  winner_num: 2,
  end_time: Date.UTC(2026, 11, 24),
  description: 'Be nice',
  participants: ['u1', 'u2', 'u3'],
};

describe('renderGiveaway', () => {
  it('puts the entry button beside the entrant count while open', () => {
    const card = renderGiveaway(view, { kind: 'open' }, t);

    expect(cardButtonIds(card)).toEqual(['giveaway|enter']);
    expect(textBesideButton(card, 'giveaway|enter')).toBe(
      'replies:giveaway.line_entrants:{"count":3}',
    );
    const text = cardText(card);
    expect(text).toContain('replies:giveaway.announce_title:{"prize":"Nitro"}');
    expect(text).toContain('Be nice');
    expect(text).toContain('<@owner>');
    expect(cardAccent(card)).toBe(EMBED_COLORS.celebration);
    const button = (
      card[0]?.toJSON() as { components: { accessory?: { style: number } }[] }
    ).components.find((component) => component.accessory)?.accessory;
    expect(button?.style).toBe(ButtonStyle.Success);
  });

  it('shows the winners once ended, without buttons', () => {
    const card = renderGiveaway(view, { kind: 'ended', winners: ['u1', 'u3'] }, t);

    expect(cardButtonIds(card)).toEqual([]);
    expect(cardText(card)).toContain('replies:giveaway.title_ended:{"prize":"Nitro"}');
    expect(cardText(card)).toContain('replies:giveaway.line_winners:{"winners":"<@u1> <@u3>"}');
    expect(cardAccent(card)).toBe(EMBED_COLORS.neutral);
  });

  it('says nobody entered when an ended giveaway has no winners', () => {
    const card = renderGiveaway(view, { kind: 'ended', winners: [] }, t);
    expect(cardText(card)).toContain('replies:giveaway.line_no_entrants');
  });

  it('marks a cancelled giveaway without buttons', () => {
    const card = renderGiveaway(view, { kind: 'cancelled' }, t);

    expect(cardButtonIds(card)).toEqual([]);
    expect(cardText(card)).toContain('replies:giveaway.title_cancelled:{"prize":"Nitro"}');
    expect(cardText(card)).toContain('replies:giveaway.cancelled_footer');
  });

  it('keeps 999 winners within the V2 limits with an "N more" line', () => {
    const winners = Array.from({ length: 999 }, (_, i) => `1${String(i).padStart(18, '0')}`);
    const card = renderGiveaway(
      { ...view, prize: 'p'.repeat(200), description: 'd'.repeat(1000), winner_num: 999 },
      { kind: 'ended', winners },
      t,
    );

    const shown = cardText(card).match(/<@1\d{18}>/g) ?? [];
    expect(shown.length).toBeGreaterThan(50);
    // The test translator JSON-encodes params, so the nested line is escaped.
    expect(cardText(card)).toContain(
      `replies:giveaway.and_more:{\\"count\\":${String(999 - shown.length)}}`,
    );
    expect(v2TextLength(card)).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components(card)).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
  });
});
