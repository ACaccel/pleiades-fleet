/**
 * A giveaway's Components V2 card: open with the entry button beside the
 * entrant count, then ended with its winners, or cancelled. Mentions
 * render without pinging; the winner ping is a separate plain-text
 * message, and the payload helpers set `allowedMentions: { parse: [] }`.
 */
import { ButtonStyle, ContainerBuilder, time, TimestampStyles } from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { encodeId } from '../../infra/discord/custom-id';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  actionButton,
  divider,
  joinWithinLimit,
  sectionWithButton,
  textBlock,
  v2TextLength,
  type V2TopLevelComponent,
} from '../../infra/discord/v2';

/** Entry button; `buttons/giveaway` routes on the second segment. */
const GIVEAWAY_ENTER_BUTTON = encodeId('giveaway', 'enter');

const K = 'replies:giveaway';

/** The stored fields the card shows; a lean `GiveawayDoc` satisfies it. */
export interface GiveawayView {
  readonly prize: string;
  readonly prize_owner_id: string;
  readonly winner_num: number;
  readonly end_time: number;
  readonly description?: string | null;
  readonly participants?: readonly string[] | null;
}

export type GiveawayCardState =
  | { readonly kind: 'open' }
  | { readonly kind: 'ended'; readonly winners: readonly string[] }
  | { readonly kind: 'cancelled' };

const unix = (at: number): number => Math.floor(at / 1000);

const buildCard = (
  view: GiveawayView,
  state: GiveawayCardState,
  winners: string,
  t: BoundTranslate,
): ContainerBuilder => {
  const title =
    state.kind === 'open'
      ? t(`${K}.announce_title`, { prize: view.prize })
      : t(`${K}.title_${state.kind}`, { prize: view.prize });
  const heading = `## ${title}`;
  const end = unix(view.end_time);
  const card = new ContainerBuilder()
    .setAccentColor(state.kind === 'open' ? EMBED_COLORS.celebration : EMBED_COLORS.neutral)
    .addTextDisplayComponents(
      view.description ? textBlock(heading, view.description) : textBlock(heading),
      textBlock(
        t(`${K}.line_owner`, { owner: `<@${view.prize_owner_id}>` }),
        t(`${K}.line_winner_count`, { count: view.winner_num }),
        state.kind === 'open'
          ? t(`${K}.line_end`, {
              time: `${time(end, TimestampStyles.FullDateShortTime)} (${time(end, TimestampStyles.RelativeTime)})`,
            })
          : t(`${K}.line_end`, { time: time(end, TimestampStyles.FullDateShortTime) }),
      ),
    )
    .addSeparatorComponents(divider());
  switch (state.kind) {
    case 'open':
      return card
        .addSectionComponents(
          sectionWithButton(
            t(`${K}.line_entrants`, { count: view.participants?.length ?? 0 }),
            actionButton(GIVEAWAY_ENTER_BUTTON, t(`${K}.button_enter`), ButtonStyle.Success),
          ),
        )
        .addTextDisplayComponents(textBlock(`-# ${t(`${K}.announce_footer`)}`));
    case 'ended':
      return card.addTextDisplayComponents(
        textBlock(
          state.winners.length > 0
            ? t(`${K}.line_winners`, { winners })
            : t(`${K}.line_no_entrants`),
        ),
        textBlock(`-# ${t(`${K}.ended_footer`)}`),
      );
    case 'cancelled':
      return card.addTextDisplayComponents(textBlock(`-# ${t(`${K}.cancelled_footer`)}`));
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/**
 * The card for `view` in `state`. An ended card lists its winners within
 * the 4000-character budget, ending in an "N more" line if they do not fit.
 */
export const renderGiveaway = (
  view: GiveawayView,
  state: GiveawayCardState,
  t: BoundTranslate,
): V2TopLevelComponent[] => {
  if (state.kind !== 'ended' || state.winners.length === 0) {
    return [buildCard(view, state, '', t)];
  }
  const budget = V2_MAX_TEXT_LENGTH - v2TextLength([buildCard(view, state, '', t)]);
  const winners = joinWithinLimit(
    state.winners.map((id) => `<@${id}>`),
    { maxLength: budget, separator: ' ', more: (count) => t(`${K}.and_more`, { count }) },
  );
  return [buildCard(view, state, winners, t)];
};
